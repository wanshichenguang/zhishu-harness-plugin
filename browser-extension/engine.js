// Generated from browser-mvp 0.5.35 by scripts/sync-browser.mjs. Edit the upstream actions, then sync.

const MAX_MESSAGE_TEXT_LENGTH = 1024 * 1024;
const SCREENCAST_FRAME_TIMEOUT_MS = 2000;
const SCREENSHOT_CAPTURE_TIMEOUT_MS = 2000;
const CDP_IDLE_DETACH_MS = 15000;
const AUTOMATION_CURSOR_STORAGE_PREFIX = "automationCursor:";

const attachedTabIds = new Set();
const debuggerAttachPromisesByTabId = new Map();
const debuggerDetachTimersByTabId = new Map();
const activeCdpRequestsByTabId = new Map();
const enabledCdpDomainsByTarget = new Map();
const isolatedWorldsByTarget = new Map();
const SNAPSHOT_TTL_MS = 15000;
const MAX_SNAPSHOT_NODES = 1000;
let nextSnapshotNumber = 0;
const snapshotCache = new Map();
const tabSnapshotStates = new Map();
const pendingScreencastFrames = new Map();
const screencastQueuesByTabId = new Map();
const renderedInputTabs = new Set();
// CDP input does not move the Windows mouse pointer. Preserve the last CSS
// viewport coordinate per tab and paint the indicator into the returned bitmap.
// Never add cursor or highlight nodes to the business page: a closed shadow root
// still leaves a host element that page scripts and MutationObserver can detect.
const automationCursorStatesByTabId = new Map();

const activeDialogsByTabId = new Map();
const dialogOpenWaitersByTabId = new Map();
const browserEventWaitersByTabId = new Map();

const frameContextsByTabId = new Map();
const childSessionsByTabId = new Map();

const MAX_NETWORK_BODY_CHARACTERS = 1024 * 1024;
const BROWSER_SESSIONS_STORAGE_KEY = "browserClientSessions";

class BrowserActionError extends Error {
  constructor(message, code = "INTERNAL_ERROR", data = undefined) {
    super(message);
    this.name = "BrowserActionError";
    this.code = code;
    this.data = data;
  }
}

async function ensureDebuggerAttached(tabId) {
  if (attachedTabIds.has(tabId)) return;
  const existing = debuggerAttachPromisesByTabId.get(tabId);
  if (existing) return existing;
  const attaching = (async () => {
    try {
      await chrome.debugger.attach({tabId}, "1.3");
    } catch (error) {
      const message = String(error?.message || error);
      if (!message.toLowerCase().includes("already attached")) throw error;
      // MV3 worker suspension can leave this extension's debugger session alive
      // while its in-memory Set is empty. Probe before reuse: Chrome returns the
      // same "not attached" failure when a different debugger owns the target.
      try {
        await chrome.debugger.sendCommand({tabId}, "Page.getFrameTree", {});
      } catch (probeError) {
        throw new BrowserActionError(
          "The tab debugger is owned by another tool or stale Chrome session",
          "DEBUGGER_BUSY",
          {tab_id: tabId, attach_error: message, probe_error: String(probeError?.message || probeError)}
        );
      }
    }
    attachedTabIds.add(tabId);
  })();
  debuggerAttachPromisesByTabId.set(tabId, attaching);
  try { await attaching; }
  finally { debuggerAttachPromisesByTabId.delete(tabId); }
}

function cdpTargetKey(tabId, sessionId = null) {
  return `${tabId}:${sessionId || "root"}`;
}

function hasBrowserEventWaiters(tabId) {
  const prefix = `${tabId}:`;
  return Array.from(browserEventWaitersByTabId.keys()).some((key) => key.startsWith(prefix));
}

function clearDebuggerDetachTimer(tabId) {
  const timer = debuggerDetachTimersByTabId.get(tabId);
  if (timer) clearTimeout(timer);
  debuggerDetachTimersByTabId.delete(tabId);
}

function scheduleDebuggerDetach(tabId) {
  clearDebuggerDetachTimer(tabId);
  if (!attachedTabIds.has(tabId) || (activeCdpRequestsByTabId.get(tabId) || 0) > 0) return;
  if (pendingScreencastFrames.has(tabId) || hasBrowserEventWaiters(tabId) || activeDialogsByTabId.has(tabId)) return;
  const timer = setTimeout(async () => {
    debuggerDetachTimersByTabId.delete(tabId);
    if ((activeCdpRequestsByTabId.get(tabId) || 0) > 0 || hasBrowserEventWaiters(tabId) || activeDialogsByTabId.has(tabId)) return;
    try { await chrome.debugger.detach({tabId}); } catch {}
  }, CDP_IDLE_DETACH_MS);
  debuggerDetachTimersByTabId.set(tabId, timer);
}

async function withCdpActivity(tabId, callback) {
  clearDebuggerDetachTimer(tabId);
  activeCdpRequestsByTabId.set(tabId, (activeCdpRequestsByTabId.get(tabId) || 0) + 1);
  try {
    await ensureDebuggerAttached(tabId);
    return await callback();
  } finally {
    const remaining = Math.max(0, (activeCdpRequestsByTabId.get(tabId) || 1) - 1);
    if (remaining) activeCdpRequestsByTabId.set(tabId, remaining);
    else activeCdpRequestsByTabId.delete(tabId);
    scheduleDebuggerDetach(tabId);
  }
}

function domainEnableParams(domain) {
  if (domain !== "Network") return {};
  return {
    maxTotalBufferSize: 10 * 1024 * 1024,
    maxResourceBufferSize: MAX_NETWORK_BODY_CHARACTERS,
    maxPostDataSize: 64 * 1024
  };
}

async function ensureCdpDomain(tabId, domain, sessionId = null) {
  const targetKey = cdpTargetKey(tabId, sessionId);
  const enabled = enabledCdpDomainsByTarget.get(targetKey) || new Set();
  if (enabled.has(domain)) return;
  await sendCdpSession(tabId, sessionId, `${domain}.enable`, domainEnableParams(domain));
  const current = enabledCdpDomainsByTarget.get(targetKey) || new Set();
  current.add(domain);
  enabledCdpDomainsByTarget.set(targetKey, current);
}

async function ensureFrameDiscovery(tabId) {
  await ensureCdpDomain(tabId, "Runtime");
  const domains = enabledCdpDomainsByTarget.get(cdpTargetKey(tabId));
  if (domains?.has("FrameDiscovery")) return;
  // Auto-attach is scoped to the current tab. Never enumerate or attach
  // the browser-wide list of frames from other tabs.
  await sendCdp(tabId, "Target.setAutoAttach", {
    autoAttach:true, waitForDebuggerOnStart:false, flatten:true,
    filter:[{type:"iframe", exclude:false}]
  });
  domains?.add("FrameDiscovery");
}

async function initializeChildFrameSession(tabId, sessionId) {
  const debuggee = {tabId, sessionId};
  const sessions = childSessionsByTabId.get(tabId) || new Set();
  sessions.add(sessionId);
  childSessionsByTabId.set(tabId, sessions);
  await ensureCdpDomain(tabId, "Runtime", sessionId).catch(() => undefined);
  if (enabledCdpDomainsByTarget.get(cdpTargetKey(tabId))?.has("Network")) {
    await ensureCdpDomain(tabId, "Network", sessionId).catch(() => undefined);
  }
  // Auto-attach is not recursive: every OOPIF session must opt in so nested
  // cross-origin frames become addressable through the same flat root session.
  await chrome.debugger.sendCommand(debuggee, "Target.setAutoAttach", {
    autoAttach: true,
    waitForDebuggerOnStart: false,
    flatten: true,
    filter: [{type: "iframe", exclude: false}]
  }).catch(() => undefined);
}

async function resetDebuggerAfterTimeout(tabId) {
  // A hanging CDP command can otherwise leave the extension believing it owns a
  // responsive debugger target forever. Detach best-effort so the next browser
  // operation creates a clean attachment instead of inheriting that dead state.
  attachedTabIds.delete(tabId);
  clearDebuggerDetachTimer(tabId);
  try { await chrome.debugger.detach({tabId}); } catch {}
}

async function sendCdp(tabId, method, params = {}, timeoutMs = 10000) {
  return sendCdpSession(tabId, null, method, params, timeoutMs);
}

async function ensureIsolatedExecutionContext(tabId, sessionId = null, frameId = null) {
  const targetKey = cdpTargetKey(tabId, sessionId);
  const worlds = isolatedWorldsByTarget.get(targetKey) || new Map();
  if (frameId && worlds.has(frameId)) return worlds.get(frameId);
  const debuggee = {tabId, ...(sessionId ? {sessionId} : {})};
  let targetFrameId = frameId;
  if (!targetFrameId) {
    const frameTree = await chrome.debugger.sendCommand(debuggee, "Page.getFrameTree", {});
    targetFrameId = frameTree?.frameTree?.frame?.id;
  }
  if (!targetFrameId) throw new BrowserActionError("Cannot resolve a frame for isolated execution", "FRAME_CONTEXT_NOT_FOUND");
  if (worlds.has(targetFrameId)) return worlds.get(targetFrameId);
  const worldName = `extension-isolated-${chrome.runtime.id}`;
  const created = await chrome.debugger.sendCommand(debuggee, "Page.createIsolatedWorld", {
    frameId: targetFrameId,
    worldName,
    grantUniveralAccess: false
  });
  if (!Number.isInteger(created?.executionContextId)) {
    throw new BrowserActionError("Chrome did not create an isolated execution context", "FRAME_CONTEXT_NOT_FOUND");
  }
  worlds.set(targetFrameId, created.executionContextId);
  isolatedWorldsByTarget.set(targetKey, worlds);
  return created.executionContextId;
}

async function sendCdpSession(tabId, sessionId, method, params = {}, timeoutMs = 10000, retryDetached = true) {
  try {
    return await withCdpActivity(tabId, async () => {
      let commandParams = params;
      if (method === "Runtime.evaluate") {
        const mainWorld = params.__mainWorld === true;
        commandParams = {...params};
        delete commandParams.__mainWorld;
        if (!mainWorld && commandParams.contextId == null) {
          commandParams.contextId = await ensureIsolatedExecutionContext(tabId, sessionId);
        }
      }
      return withTimeout(
        chrome.debugger.sendCommand({tabId, ...(sessionId ? {sessionId} : {})}, method, commandParams),
        timeoutMs,
        `CDP ${method} timed out after ${timeoutMs} ms`
      );
    });
  } catch (error) {
    if (error?.code === "CDP_TIMEOUT") await resetDebuggerAfterTimeout(tabId);
    const message = String(error?.message || error);
    if (message.toLowerCase().includes("not attached")) {
      attachedTabIds.delete(tabId);
      clearDebuggerDetachTimer(tabId);
      for (const key of enabledCdpDomainsByTarget.keys()) if (key.startsWith(`${tabId}:`)) enabledCdpDomainsByTarget.delete(key);
      for (const key of isolatedWorldsByTarget.keys()) if (key.startsWith(`${tabId}:`)) isolatedWorldsByTarget.delete(key);
      frameContextsByTabId.delete(tabId);
      childSessionsByTabId.delete(tabId);
      if (retryDetached && !sessionId) return sendCdpSession(tabId, null, method, params, timeoutMs, false);
      throw new BrowserActionError(
        "Chrome detached the debugger before the command completed",
        "DEBUGGER_DETACHED",
        {tab_id: tabId, method, session_id: sessionId || null, cause: message}
      );
    }
    throw error;
  }
}

async function withTimeout(promise, timeoutMs, message) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new BrowserActionError(message, "CDP_TIMEOUT")), timeoutMs);
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function cdpValue(result) {
  return result?.result?.value;
}

async function waitForFrameContext(tabId, frameId, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  do {
    const context = frameContextsByTabId.get(tabId)?.get(frameId);
    if (context) return context;
    await new Promise((resolve) => setTimeout(resolve, 25));
  } while (Date.now() < deadline);
  throw new BrowserActionError(`No execution context became available for frame ${frameId}`, "FRAME_CONTEXT_NOT_FOUND", {frame_id: frameId});
}

async function resolveFrameExecutionTarget(tabId, framePath) {
  await ensureFrameDiscovery(tabId);
  let sessionId = null;
  let contextId = null;
  let offsetX = 0;
  let offsetY = 0;
  let mainWorldId;
  for (const selector of framePath) {
    const evaluated = await sendCdpSession(tabId, sessionId, "Runtime.evaluate", {
      expression: `document.querySelector(${JSON.stringify(selector)})`,
      ...(contextId == null ? {} : {contextId}),
      returnByValue: false
    });
    const objectId = evaluated?.result?.objectId;
    if (!objectId) throw new BrowserActionError(`Frame locator did not match: ${selector}`, "FRAME_NOT_FOUND");
    const ownerRect = await sendCdpSession(tabId, sessionId, "Runtime.callFunctionOn", {
      objectId,
      functionDeclaration: "function(){const r=this.getBoundingClientRect();return {x:r.left+(this.clientLeft||0),y:r.top+(this.clientTop||0)}}",
      returnByValue: true
    });
    const rect = cdpValue(ownerRect) || {x: 0, y: 0};
    offsetX += Number(rect.x) || 0;
    offsetY += Number(rect.y) || 0;
    const described = await sendCdpSession(tabId, sessionId, "DOM.describeNode", {objectId, depth: 1, pierce: true});
    await sendCdpSession(tabId, sessionId, "Runtime.releaseObject",{objectId}).catch(() => {});
    const frameId = described?.node?.frameId || described?.node?.contentDocument?.frameId;
    if (!frameId) throw new BrowserActionError(`Matched element is not a frame: ${selector}`, "FRAME_OWNER_INVALID");
    const context = await waitForFrameContext(tabId, frameId);
    sessionId = context.sessionId || null;
    mainWorldId = context.contextId;
    contextId = await ensureIsolatedExecutionContext(tabId, sessionId, frameId);
  }
  return {sessionId, contextId, mainWorldId, offsetX, offsetY};
}

async function prepareLocatorTarget(tabId, message) {
  const spec = normalizeLocatorSpec(message);
  if (!spec) throw new BrowserActionError("Locator specification is required", "LOCATOR_REQUIRED");
  if (!spec.frame_path?.length) return {spec, sessionId: null, contextId: null, offsetX: 0, offsetY: 0};
  const target = await resolveFrameExecutionTarget(tabId, spec.frame_path);
  return {...target, spec: {...spec, frame_path: []}};
}

async function ensureInteractiveViewport(tab) {
  const readViewport = async () => cdpValue(await sendCdp(tab.id, "Runtime.evaluate", {
    expression: "({width:window.innerWidth,height:window.innerHeight})",
    returnByValue: true
  }));
  let viewport = await readViewport();
  if (viewport?.width > 0 && viewport?.height > 0) return viewport;

  // Do not activate a tab or restore/focus its window behind the user's back.
  const deadline = Date.now() + 1000;
  do {
    viewport = await readViewport();
    if (viewport?.width > 0 && viewport?.height > 0) return viewport;
    await new Promise((resolve) => setTimeout(resolve, 50));
  } while (Date.now() < deadline);
  throw new BrowserActionError("The target tab has no interactive viewport; activate it explicitly before retrying", "VIEWPORT_UNAVAILABLE");
}

async function withTabScreencastLock(tabId, operation) {
  const previous = screencastQueuesByTabId.get(tabId) || Promise.resolve();
  const current = previous.catch(() => undefined).then(operation);
  screencastQueuesByTabId.set(tabId, current);
  try {
    return await current;
  } finally {
    if (screencastQueuesByTabId.get(tabId) === current) screencastQueuesByTabId.delete(tabId);
  }
}

function createScreencastFrameWaiter(tabId, startedAtSeconds) {
  let timer;
  let resolvePromise;
  const diagnostics = {
    allEventsSeen: 0,
    screencastEventsSeen: 0,
    staleFrames: 0,
    startedAtSeconds
  };
  const promise = new Promise((resolve) => {
    resolvePromise = resolve;
    timer = setTimeout(() => finish(null, "frame-timeout"), SCREENCAST_FRAME_TIMEOUT_MS);
  });
  const waiter = {diagnostics, startedAtSeconds, finish};

  function finish(value, reason) {
    if (pendingScreencastFrames.get(tabId) !== waiter) return;
    pendingScreencastFrames.delete(tabId);
    clearTimeout(timer);
    resolvePromise({frame: value, diagnostics: {...diagnostics, reason}});
  }

  pendingScreencastFrames.set(tabId, waiter);
  return {diagnostics, promise, cancel: () => finish(null, "cancelled")};
}

function handleInternalScreencastEvent(tabId, method, params) {
  const waiter = pendingScreencastFrames.get(tabId);
  if (!waiter) return;
  waiter.diagnostics.allEventsSeen += 1;
  waiter.diagnostics.lastEventMethod = method;
  if (method === "Page.screencastFrame" || method === "Page.screencastVisibilityChanged") {
    waiter.diagnostics.screencastEventsSeen += 1;
  }
  // Visibility is diagnostic information, not a terminal condition. Chrome
  // may emit visible=false immediately before delivering a valid fresh frame
  // for a background tab. Ending the wait here races Page.stopScreencast
  // against the captureScreenshot fallback and makes feedback intermittent.
  if (method === "Page.screencastVisibilityChanged") {
    waiter.diagnostics.visible = params?.visible;
    return;
  }
  if (method !== "Page.screencastFrame") return;

  const sessionId = params?.sessionId;
  const timestamp = params?.metadata?.timestamp;
  waiter.diagnostics.lastTimestamp = timestamp;
  waiter.diagnostics.frameMetadata = {
    deviceWidth: params?.metadata?.deviceWidth,
    deviceHeight: params?.metadata?.deviceHeight,
    pageScaleFactor: params?.metadata?.pageScaleFactor,
    offsetTop: params?.metadata?.offsetTop,
    scrollOffsetX: params?.metadata?.scrollOffsetX,
    scrollOffsetY: params?.metadata?.scrollOffsetY
  };
  if (!Number.isInteger(sessionId) || typeof params?.data !== "string") return;
  if (Number.isFinite(timestamp) && timestamp < waiter.startedAtSeconds) {
    waiter.diagnostics.staleFrames += 1;
    sendCdp(tabId, "Page.screencastFrameAck", {sessionId}).catch(() => undefined);
    return;
  }
  waiter.finish({data: params.data, sessionId}, "frame-received");
}

async function captureScreencastFrame(tabId, format) {
  await ensureCdpDomain(tabId, "Page");
  return withTabScreencastLock(tabId, async () => {
    const waiter = createScreencastFrameWaiter(tabId, Date.now() / 1000);
    try {
      const tab = await chrome.tabs.get(tabId);
      waiter.diagnostics.tabActive = tab.active === true;
      waiter.diagnostics.windowId = tab.windowId;
    } catch {
      waiter.diagnostics.tabActive = null;
    }
    let started = false;
    try {
      const params = {everyNthFrame: 1, format};
      if (format === "jpeg") params.quality = 80;
      await sendCdp(tabId, "Page.startScreencast", params);
      started = true;
      const waited = await waiter.promise;
      const frame = waited.frame;
      if (!frame) return {data: null, diagnostics: waited.diagnostics};

      // Chrome requires the frame to be acknowledged. Stop first so another
      // queued screenshot cannot accidentally consume a frame from this run.
      await withTimeout(sendCdp(tabId, "Page.stopScreencast"), 1000, "Stop screencast timed out");
      started = false;
      await withTimeout(
        sendCdp(tabId, "Page.screencastFrameAck", {sessionId: frame.sessionId}),
        1000,
        "Screencast frame acknowledgement timed out"
      );
      return {data: frame.data, diagnostics: waited.diagnostics};
    } catch (error) {
      return {
        data: null,
        diagnostics: {...waiter.diagnostics, error: String(error?.message || error), reason: "screencast-error"}
      };
    } finally {
      waiter.cancel();
      if (started) {
        await withTimeout(sendCdp(tabId, "Page.stopScreencast"), 1000, "Stop screencast timed out").catch(() => undefined);
      }
    }
  });
}

// A never-shown background tab can have a valid DOM and viewport but discard
// CDP mouse events until Chrome produces a compositor frame. A lone screenshot
// can itself stall on a minimized window. Request both concurrently, once per
// document, without retaining the pixels or replaying the user's action.
async function prepareInputFrame(tab) {
  if (renderedInputTabs.has(tab.id)) return;
  if (tab.active && (await chrome.windows.get(tab.windowId)).state !== "minimized") return;
  await ensureCdpDomain(tab.id, "Page");
  const [shot, cast] = await Promise.all([
    sendCdp(tab.id, "Page.captureScreenshot", {
      format:"jpeg", quality:5, fromSurface:true, captureBeyondViewport:false
    }, 3000).catch(() => null),
    captureScreencastFrame(tab.id, "jpeg")
  ]);
  if (!shot?.data && !cast?.data) {
    throw new BrowserActionError("Background frame not ready; no input sent", "INPUT_FRAME_UNAVAILABLE");
  }
  renderedInputTabs.add(tab.id);
}

async function getAutomationCursorState(tabId) {
  let previous = automationCursorStatesByTabId.get(tabId);
  if (!previous) {
    // Manifest V3 may suspend this service worker between two browser actions.
    // Session storage survives worker suspension, unlike this module's Map,
    // and contains coordinates only, never page content or credentials.
    const storageKey = `${AUTOMATION_CURSOR_STORAGE_PREFIX}${tabId}`;
    const stored = (await chrome.storage.session.get(storageKey))[storageKey];
    if (Number.isFinite(stored?.x) && Number.isFinite(stored?.y)) {
      previous = {x: stored.x, y: stored.y, click: false, dragging: false};
      automationCursorStatesByTabId.set(tabId, previous);
    }
  }
  return previous || null;
}

async function updateAutomationCursor(tabId, x = undefined, y = undefined, options = {}) {
  const previous = await getAutomationCursorState(tabId);
  const nextX = Number.isFinite(Number(x)) ? Number(x) : previous?.x;
  const nextY = Number.isFinite(Number(y)) ? Number(y) : previous?.y;
  if (!Number.isFinite(nextX) || !Number.isFinite(nextY)) return {visible: false};

  const state = {
    x: nextX,
    y: nextY,
    click: options.click === true,
    dragging: options.dragging === true,
    updatedAt: Date.now()
  };
  const persistentState = {x: nextX, y: nextY};
  automationCursorStatesByTabId.set(tabId, state);
  await chrome.storage.session.set({[`${AUTOMATION_CURSOR_STORAGE_PREFIX}${tabId}`]: persistentState});
  return {visible: true, ...state};
}

function decodeBase64Bytes(data) {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function encodeBase64Bytes(bytes) {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

function drawScreenshotCursor(context, cursor, scaleX, scaleY) {
  if (!cursor || !Number.isFinite(cursor.x) || !Number.isFinite(cursor.y)) return;
  const x = cursor.x * scaleX;
  const y = cursor.y * scaleY;
  const scale = Math.max(1, (scaleX + scaleY) / 2);
  context.save();
  context.translate(x, y);
  context.scale(scale, scale);
  context.lineJoin = "round";
  context.lineWidth = 3;
  context.strokeStyle = "rgba(255,255,255,.95)";
  context.fillStyle = "#111111";
  context.beginPath();
  context.moveTo(0, 0);
  context.lineTo(0, 23);
  context.lineTo(6, 17);
  context.lineTo(11, 28);
  context.lineTo(15, 26);
  context.lineTo(10, 16);
  context.lineTo(20, 16);
  context.closePath();
  context.stroke();
  context.fill();
  context.fillStyle = cursor.dragging ? "#2563eb" : "#ef4444";
  context.strokeStyle = "#ffffff";
  context.lineWidth = 2;
  context.beginPath();
  context.arc(0, 0, 4, 0, Math.PI * 2);
  context.fill();
  context.stroke();
  if (cursor.click) {
    context.strokeStyle = "rgba(239,68,68,.9)";
    context.lineWidth = 3;
    context.beginPath();
    context.arc(0, 0, 13, 0, Math.PI * 2);
    context.stroke();
  }
  context.restore();
}

async function decorateScreenshotData(data, format, viewport, options = {}) {
  if (!data || typeof OffscreenCanvas !== "function" || typeof createImageBitmap !== "function") return data;
  const mimeType = format === "png" ? "image/png" : "image/jpeg";
  const bitmap = await createImageBitmap(new Blob([decodeBase64Bytes(data)], {type: mimeType}));
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d");
    if (!context) return data;
    context.drawImage(bitmap, 0, 0);
    const viewportWidth = Number(viewport?.width) || bitmap.width;
    const viewportHeight = Number(viewport?.height) || bitmap.height;
    const scaleX = bitmap.width / viewportWidth;
    const scaleY = bitmap.height / viewportHeight;
    for (const box of options.boxes || []) {
      if (![box?.x, box?.y, box?.width, box?.height].every(Number.isFinite)) continue;
      context.strokeStyle = "#ff2d55";
      context.lineWidth = Math.max(2, 2 * ((scaleX + scaleY) / 2));
      context.strokeRect(box.x * scaleX, box.y * scaleY, box.width * scaleX, box.height * scaleY);
    }
    drawScreenshotCursor(context, options.cursor, scaleX, scaleY);
    const decorated = await canvas.convertToBlob({type: mimeType, ...(format === "jpeg" ? {quality: 0.8} : {})});
    return encodeBase64Bytes(new Uint8Array(await decorated.arrayBuffer()));
  } finally {
    bitmap.close();
  }
}

async function readCssViewport(tabId) {
  const viewport = cdpValue(await sendCdp(tabId, "Runtime.evaluate", {
    expression: "({width:window.innerWidth,height:window.innerHeight})",
    returnByValue: true
  })) || {};
  const width = Number(viewport.width);
  const height = Number(viewport.height);
  if (!(width > 0 && height > 0)) {
    throw new BrowserActionError("Cannot determine the CSS viewport", "VIEWPORT_UNAVAILABLE");
  }
  return {width, height};
}

function assertPointWithinViewport(x, y, viewport, action = "pointer action") {
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw new BrowserActionError(`${action} requires finite x and y`, "INVALID_PARAMS");
  }
  const width = Number(viewport.width);
  const height = Number(viewport.height);
  if (x < 0 || y < 0 || x >= width || y >= height) {
    throw new BrowserActionError(
      `${action} coordinate (${x}, ${y}) is outside the CSS viewport ${width}x${height}; refresh geometry after scrolling`,
      "COORDINATE_OUTSIDE_VIEWPORT",
      {x, y, viewport: {width, height}}
    );
  }
  return {width, height};
}

async function assertPointInViewport(tabId, x, y, action = "pointer action") {
  return assertPointWithinViewport(x, y, await readCssViewport(tabId), action);
}

async function restoreAutomationCursorState(tabId) {
  const storageKey = `${AUTOMATION_CURSOR_STORAGE_PREFIX}${tabId}`;
  const memoryState = automationCursorStatesByTabId.get(tabId);
  const storedState = memoryState || (await chrome.storage.session.get(storageKey))[storageKey];
  if (!Number.isFinite(storedState?.x) || !Number.isFinite(storedState?.y)) return;
  automationCursorStatesByTabId.set(tabId, {x: storedState.x, y: storedState.y, click: false, dragging: false});
}

async function captureScreenshot(tabId, format = "jpeg", options = {}) {
  const startedAt = Date.now();
  const normalizedFormat = format === "png" ? "png" : "jpeg";
  const cursor = await getAutomationCursorState(tabId).catch(() => null);
  let viewport = null;
  try {
    viewport = cdpValue(await sendCdp(tabId, "Runtime.evaluate", {
      expression: "({width:window.innerWidth,height:window.innerHeight,devicePixelRatio:window.devicePixelRatio,hidden:document.hidden})",
      returnByValue: true
    }));
  } catch {}
  // Screencast can emit a new timestamp with old pixels for hidden tabs.
  // Request an on-demand viewport capture before considering that fallback.
  const params = {format: normalizedFormat, fromSurface: true, captureBeyondViewport: false};
  if (normalizedFormat === "jpeg") params.quality = 80;
  // On a throttled background tab a pending screenshot may need a compositor
  // tick. Start the existing fallback once, halfway through the budget, to
  // trigger that tick. Never prefer its potentially stale frame over the shot.
  let captureError, fallback, wakeTimer;
  const startFallback = () => fallback ??= captureScreencastFrame(tabId, normalizedFormat).catch(error => ({
    data: null, diagnostics: {reason: "screencast-error", error: String(error?.message || error)}
  }));
  try {
    if (viewport?.hidden) wakeTimer = setTimeout(startFallback, SCREENSHOT_CAPTURE_TIMEOUT_MS / 2);
    const captured = await withTimeout(
      sendCdp(tabId, "Page.captureScreenshot", params),
      SCREENSHOT_CAPTURE_TIMEOUT_MS,
      "On-demand screenshot timed out"
    ).finally(() => clearTimeout(wakeTimer));
    if (typeof captured?.data !== "string" || !captured.data.length) throw new Error("Chrome returned an empty screenshot");
    const data = await decorateScreenshotData(captured.data, normalizedFormat, viewport, {...options, cursor}).catch(() => captured.data);
    return {
      ...captured, data, elapsed_ms: Date.now() - startedAt,
      format: normalizedFormat, mode: "capture-screenshot", viewport,
      freshness: {status: "on-demand", verified: false}
    };
  } catch (error) {
    captureError = String(error?.message || error);
  }

  const screencast = await startFallback();
  const freshness = {
    status: "unverified", verified: false,
    warning: "On-demand capture failed. This screencast image may show older page content even with a new timestamp; do not infer input failure from an empty field in this image."
  };
  if (screencast.data) {
    const data = await decorateScreenshotData(screencast.data, normalizedFormat, viewport, {...options, cursor}).catch(() => screencast.data);
    return {
      data, elapsed_ms: Date.now() - startedAt, format: normalizedFormat,
      mode: "screencast-fallback", viewport, freshness,
      capture_error: captureError, screencast: screencast.diagnostics
    };
  }
  return {
    data: null, elapsed_ms: Date.now() - startedAt, format: normalizedFormat,
    mode: "unavailable", viewport, freshness: {status: "unavailable", verified: false},
    capture_error: captureError, screencast: screencast.diagnostics
  };
}

async function getTab(tabId) {
  if (Number.isInteger(tabId)) {
    try { return await chrome.tabs.get(tabId); }
    catch (error) {
      if (!/No tab with id|Invalid tab ID/i.test(error.message)) throw error;
      throw new BrowserActionError("Tab is closed or no longer exists; list tabs and confirm the target", "TAB_NOT_FOUND", {tab_id:tabId});
    }
  }
  const [activeTab] = await chrome.tabs.query({active: true, lastFocusedWindow: true});
  if (!activeTab?.id) throw new BrowserActionError("No active tab is available", "TAB_NOT_FOUND");
  return activeTab;
}

function assertControllableTab(tab) {
  const url = tab?.url || "";
  if (!isControllableUrl(url)) {
    throw new Error(`This page cannot be controlled by the extension: ${url || "unknown URL"}`);
  }
  if (!tab.id) throw new Error("The tab has no id");
}

function isControllableUrl(url) {
  if (url === "about:blank") return true;
  try {
    const protocol = new URL(url).protocol;
    return protocol === "http:" || protocol === "https:" || protocol === "file:";
  } catch {
    return false;
  }
}

const taskTabKey = id => "taskTab:" + id;
function markTaskTab(id) {
  return chrome.storage.session.set({[taskTabKey(id)]:true});
}
async function isTaskTab(id) {
  const key = taskTabKey(id);
  return (await chrome.storage.session.get(key))[key] === true;
}

async function listTabs() {
  const tabs = await chrome.tabs.query({});
  const [tasks, windowList, groupList] = await Promise.all([
    chrome.storage.session.get(tabs.map(tab => taskTabKey(tab.id))),
    chrome.windows.getAll(), chrome.tabGroups.query({})
  ]);
  const windows = new Map(windowList.map(entry => [entry.id,entry]));
  const groups = new Map(groupList.map(entry => [entry.id,entry]));
  return tabs
    .filter((tab) => isControllableUrl(tab.url))
    .map((tab) => ({
      id: tab.id,
      title: tab.title || "",
      url: tab.url || "",
      status: tab.status || "",
      active: tab.active,
      taskCreated: tasks[taskTabKey(tab.id)] === true,
      openerTabId: tab.openerTabId,
      windowFocused: windows.get(tab.windowId)?.focused,
      windowState: windows.get(tab.windowId)?.state,
      windowId: tab.windowId,
      windowType: windows.get(tab.windowId)?.type || "unknown",
      ...(groups.get(tab.groupId)?.title ? {tabGroup: groups.get(tab.groupId).title} : {})
    }));
}

async function createTabInNormalWindow(url, active) {
  const normalWindows = await chrome.windows.getAll({windowTypes:["normal"]});
  let target = null;
  try { target = await chrome.windows.getLastFocused({windowTypes:["normal"]}); } catch {}
  if (!target?.id || target.type !== "normal") {
    target = normalWindows.find((window) => window.focused)
      || normalWindows.find((window) => window.state !== "minimized")
      || normalWindows[0]
      || null;
  }
  if (target?.id) {
    const tab = await chrome.tabs.create({windowId:target.id, url, active});
    return {tab, window:target, createdWindow:false};
  }
  if (!active) throw new BrowserActionError("No normal window available for a background tab", "BACKGROUND_WINDOW_UNAVAILABLE");
  const createdWindow = await chrome.windows.create({url, focused:active, type:"normal"});
  const tab = createdWindow.tabs?.[0];
  if (!tab?.id) throw new BrowserActionError("Chrome created a normal window without a tab", "TAB_OPEN_FAILED");
  return {tab, window:createdWindow, createdWindow:true};
}

function waitForTabComplete(tabId, timeoutMs) {
  return new Promise((resolve) => {
    let finished = false;
    const finish = (value) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(listener);
      resolve(value);
    };
    const listener = (updatedTabId, changeInfo, tab) => {
      if (updatedTabId === tabId && (changeInfo.status === "complete" || tab.status === "complete")) finish(tab);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    chrome.tabs.get(tabId).then((tab) => { if (tab.status === "complete") finish(tab); }).catch(() => finish(null));
    chrome.tabs.onUpdated.addListener(listener);
  });
}

async function readBrowserSessions() {
  const stored = await chrome.storage.session.get(BROWSER_SESSIONS_STORAGE_KEY);
  const value = stored?.[BROWSER_SESSIONS_STORAGE_KEY];
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

async function writeBrowserSessions(sessions) {
  await chrome.storage.session.set({[BROWSER_SESSIONS_STORAGE_KEY]: sessions});
}

function requireBrowserSessionId(message) {
  const sessionId = String(message.session_id || "").trim();
  if (!sessionId || sessionId.length > 200) throw new BrowserActionError("A valid Browser Client session_id is required", "INVALID_SESSION");
  return sessionId;
}

function normalizeGroupRecord(value, windowId, sessionId, sessionName) {
  if (!value || typeof value !== "object") return null;
  const groupId = Number(value.groupId);
  if (!Number.isInteger(groupId)) return null;
  return {groupId, windowId:Number(value.windowId), sessionId:String(value.sessionId || ""), sessionName:String(value.sessionName || "")};
}

async function groupTabForSession(tab, message) {
  const sessionId = requireBrowserSessionId(message);
  const sessions = await readBrowserSessions();
  const session = sessions[sessionId] || {name: "浏览器任务", groups: {}};
  session.groups ||= {};
  const windowKey = String(tab.windowId);
  const sessionName = String(session.name || "浏览器任务");
  const ownerWindow = await chrome.windows.get(tab.windowId).catch(() => null);
  if (ownerWindow?.type && ownerWindow.type !== "normal") {
    delete session.groups[windowKey];
    sessions[sessionId] = session;
    await writeBrowserSessions(sessions);
    return {unsupported: true, reason: `window-type-${ownerWindow.type}-does-not-support-tab-groups`};
  }
  let record = normalizeGroupRecord(session.groups[windowKey], tab.windowId, sessionId, sessionName);
  let groupId = record?.groupId ?? Number.NaN;
  if (Number.isInteger(groupId)) {
    try {
      const group = await chrome.tabGroups.get(groupId);
      // A numeric Chrome window id is not a durable identity. If Chrome reused
      // it, the cached group may still exist in a different live window; never
      // pass that foreign group id to tabs.group().
      if (record.windowId !== tab.windowId || record.sessionId !== sessionId || record.sessionName !== sessionName ||
          group.windowId !== tab.windowId || group.title !== sessionName) {
        delete session.groups[windowKey];
        record = null;
        groupId = Number.NaN;
      }
    }
    catch {
      delete session.groups[windowKey];
      record = null;
      groupId = Number.NaN;
    }
  }
  const edit = async (operation) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      try { return await operation(); }
      catch (error) {
        if (!/Tabs cannot be edited right now/i.test(String(error?.message || error)) || attempt === 2) throw error;
        await new Promise((resolve) => setTimeout(resolve, [100, 300, 700][attempt]));
      }
    }
  };
  try {
    if (Number.isInteger(groupId)) {
      await edit(() => chrome.tabs.group({groupId, tabIds: [tab.id]}));
    } else {
      // Display names are not identities. Two simultaneous tasks can share a title.
      groupId = await edit(() => chrome.tabs.group({tabIds: [tab.id]}));
      await chrome.tabGroups.update(groupId, {title:sessionName, color:"blue", collapsed:false});
      session.groups[windowKey] = {groupId, windowId:tab.windowId, sessionId, sessionName};
    }
  }
  catch (error) {
    if (!/Grouping is not supported|cannot be grouped|tab groups?.*not supported/i.test(String(error?.message || error))) throw error;
    delete session.groups[windowKey];
    sessions[sessionId] = session;
    await writeBrowserSessions(sessions);
    return {unsupported: true, reason: "window-does-not-support-tab-groups"};
  }
  sessions[sessionId] = session;
  await writeBrowserSessions(sessions);
  return {groupId, title: sessionName};
}

// Observations are read-only; action resolution may scroll the selected node.
function inspectPage(options = {}) {
  // Lives only in the extension's isolated world, never on the page's main-world globals.
  const store = globalThis.__browserControlRefs ||= {epoch:Array.from(crypto.getRandomValues(new Uint32Array(2)),x => x.toString(36)).join(''), next:0, ids:new WeakMap(), nodes:new Map()};
  const dialogSelector = '[role="dialog"],[role="alertdialog"],dialog,[aria-modal="true"]';
  const controlSelector = 'button,input:not([type=hidden]),textarea,select,a[href],[contenteditable=true],[role=button],[role=combobox],[role=textbox],[role=link],[tabindex],[onclick],label';
  const short = (value, max = 120) => String(value || '').replace(/\s+/g, ' ').trim().slice(0, max);
  const label = (el) => short(el.getAttribute('aria-label') ||
    (el.getAttribute('aria-labelledby') || '').split(/\s+/).map(id => document.getElementById(id)?.textContent || '').join(' ') ||
    el.getAttribute('placeholder') || el.getAttribute('title') ||
    (el.matches('input,textarea,select,[contenteditable=true]') ? el.labels?.[0]?.textContent : el.innerText));
  const ref = (el) => {
    let id = store.ids.get(el);
    if (!id || !store.nodes.has(id)) {
      id = '@' + store.epoch + '-' + (++store.next);
      store.ids.set(el,id); store.nodes.set(id,new WeakRef(el));
      if (store.nodes.size > 5000) store.nodes.delete(store.nodes.keys().next().value);
    }
    return id;
  };
  const lookup = (id) => {
    const el = store.nodes.get(id)?.deref();
    if (!el?.isConnected || el.ownerDocument !== document) throw Object.assign(new Error('Reference expired or node was replaced; observe again'),{code:'REFERENCE_STALE'});
    return el;
  };
  const selectorFor = (el) => {
    if (el === document.body) return 'body';
    const parts = [];
    for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
      const id = node.getAttribute('id');
      if (id) {
        const selector = '[id=' + JSON.stringify(id) + ']';
        if (document.querySelectorAll(selector).length === 1) { parts.unshift(selector); break; }
      }
      const siblings = node.parentElement ? Array.from(node.parentElement.children).filter(x => x.tagName === node.tagName) : [node];
      parts.unshift(node.tagName.toLowerCase() + ':nth-of-type(' + (siblings.indexOf(node) + 1) + ')');
    }
    return parts.join(' > ');
  };
  const visibility = (el) => {
    const rect = el.getBoundingClientRect(), style = getComputedStyle(el);
    let reason = null;
    for (let node = el; node; node = node.parentElement) {
      const computed = getComputedStyle(node);
      if (computed.display === 'none') { reason = node === el ? 'display:none' : 'ancestor_display:none'; break; }
      if (computed.opacity === '0') { reason = 'opacity:0'; break; }
    }
    if (!reason && ['hidden', 'collapse'].includes(style.visibility)) reason = 'visibility:' + style.visibility;
    if (!reason && (!rect.width || !rect.height)) reason = 'no_layout_box';
    return {visible:!reason, hidden_reason:reason, rect:{x:rect.x,y:rect.y,width:rect.width,height:rect.height}};
  };
  const describe = (el) => {
    const state = visibility(el), dialog = el.closest(dialogSelector);
    const disabled = el.matches(':disabled,[aria-disabled=true]') || !!el.closest('[inert]');
    const x = state.rect.x + state.rect.width/2, y = state.rect.y + state.rect.height/2;
    const inViewport = x >= 0 && y >= 0 && x < innerWidth && y < innerHeight;
    const hit = state.visible && inViewport ? document.elementFromPoint(x,y) : null;
    const occluded = !!hit && hit !== el && !el.contains(hit);
    return {ref:ref(el), label:label(el), tag:el.tagName.toLowerCase(), role:el.getAttribute('role'),
      type:el.getAttribute('type'), ...state, enabled:!disabled,
      in_viewport:inViewport, occluded, expanded:el.getAttribute('aria-expanded'),
      actionable:state.visible && !disabled && !occluded, editable:el.matches('input,textarea,select,[contenteditable=true]'),
      dialog_id:dialog ? ref(dialog) : null};
  };
  const controls = (root) => Array.from(root.querySelectorAll(controlSelector + ',div,span')).filter(el =>
    el.matches(controlSelector) || (!el.children.length && short(el.textContent) && getComputedStyle(el).cursor === 'pointer'));
  const dialogSummary = (el) => {
    const all = controls(el).map(describe), shown = all.filter(x => x.visible);
    const editable = shown.filter(x => x.editable), hiddenEditable = all.filter(x => x.editable && !x.visible);
    const expansion = shown.filter(x => x.actionable && (x.expanded === 'false' || /^(maximize|expand|restore|最大化|展开|还原)$/i.test(x.label)));
    const visible = visibility(el).visible, busy = el.matches('[aria-busy=true]') || !!el.querySelector('[aria-busy=true]');
    const state = !visible ? 'hidden' : busy ? 'loading' : editable.length ? 'form-visible' :
      expansion.length && hiddenEditable.length ? 'possibly-collapsed' : 'controls-only';
    return {region_id:ref(el),title:label(el),state,visible,
      visible_editable_count:editable.length,actionable_editable_count:editable.filter(x => x.actionable).length,
      hidden_editable_count:hiddenEditable.length,visible_control_count:shown.length,
      expansion_candidates:expansion.slice(0,5).map(x => ({ref:x.ref,label:x.label})),
      expansion_candidates_total:expansion.length,expansion_candidates_truncated:expansion.length>5};
  };
  const limit = Math.min(100, Math.max(1, Number(options.limit) || 100));
  const offset = Math.max(0, Number(options.offset) || 0);
  const page = (items) => ({items:items.slice(offset, offset + limit), total:items.length, offset, limit,
    truncated:offset > 0 || offset + limit < items.length, next_offset:offset + limit < items.length ? offset + limit : null});
  const failure = (code, message, data = {}) => ({error:{code,message,data}});
  let root = document.body;
  if (!root) return failure('PAGE_NOT_READY', 'The document has no body yet');
  try {
    if (options.mode === 'change-state') {
      // Ignore focus and pointer position: neither proves that the requested UI opened.
      const dialogs = Array.from(document.querySelectorAll(dialogSelector)).map(dialogSummary);
      const items = controls(document.body).filter(el => visibility(el).visible).map(el =>
        [ref(el),label(el),el.matches(':disabled,[aria-disabled=true]'),el.getAttribute('aria-expanded'),el.checked,el.value?.length]);
      const notices = Array.from(document.querySelectorAll('[role=alert],[role=status]')).filter(el => visibility(el).visible).map(el => short(el.innerText,200));
      const source = JSON.stringify([location.href,document.readyState,dialogs,items,notices]);
      let hash = 2166136261;
      for (let i=0;i<source.length;i++) hash = Math.imul(hash ^ source.charCodeAt(i),16777619);
      return {url:location.href,signature:source.length+':'+(hash>>>0),ready:document.readyState !== 'loading' && !dialogs.some(x => x.state === 'loading'),dialogs};
    }
    if (options.region && options.region !== 'page') {
      const roots = options.region.startsWith('@') ? [lookup(options.region)] : document.querySelectorAll(options.region);
      if (roots.length !== 1) return failure('REGION_STALE', 'Region is missing or ambiguous; read the overview again', {region:options.region,match_count:roots.length});
      root = roots[0];
    }
    if (options.mode === 'require') {
      const normalize = value => String(value || '').replace(/\s+/g, ' ').trim();
      const expected = normalize(options.text);
      let targets;
      if (options.selector) {
        targets = options.selector === 'body' ? [root] : options.selector.startsWith('@')
          ? [lookup(options.selector)] : Array.from(root.querySelectorAll(options.selector));
      } else {
        // Match a standalone label, not an occurrence inside a larger ID or
        // an ancestor containing text from other conversations.
        const nodes = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        const labels = new Set();
        for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
          if (normalize(node.nodeValue) === expected) labels.add(node.parentElement);
        }
        targets = [...labels].filter(el => normalize(el.innerText) === expected);
      }
      const visible = targets.filter(el => visibility(el).visible);
      return {matched:visible.length === 1 && !!expected &&
        normalize(visible[0].innerText) === expected, visible_count:visible.length};
    }
    if (options.mode === 'condition') {
      if (options.url) return {matched:location.href.includes(options.url),url:location.href};
      if (options.text && !options.selector) {
        const matched = String(root.innerText || '').includes(options.text);
        return {matched,region:options.region || 'page'};
      }
      let matches;
      if (options.selector.startsWith('@') && store.nodes.has(options.selector) && !store.nodes.get(options.selector)?.deref()?.isConnected) matches = [];
      else matches = options.selector === 'body' && root === document.body ? [root] :
        options.selector.startsWith('@') ? [lookup(options.selector)].filter(el => root.contains(el)) : Array.from(root.querySelectorAll(options.selector));
      const states = matches.map(describe);
      const visible = states.filter(x => x.visible);
      const state = options.state || 'visible';
      const matched = state === 'detached' ? states.length === 0 : state === 'hidden' ? visible.length === 0 :
        states.some((item, index) => (state === 'attached' || (state === 'enabled' ? item.actionable : item.visible)) &&
          (!options.text || (item.visible && String(matches[index].innerText || '').includes(options.text))));
      return {matched,match_count:states.length,visible_count:visible.length,targets:states.slice(0,5)};
    }
    if (options.mode === 'resolve') {
      const matches = options.read && root === document.body && options.selector === 'body' ? [root] :
        options.selector.startsWith('@') ? [lookup(options.selector)].filter(el => root.contains(el)) : Array.from(root.querySelectorAll(options.selector));
      const described = matches.map(describe), visible = described.filter(x => x.visible);
      let selected = Number.isInteger(options.index) ? described[options.index] : visible.length === 1 ? visible[0] : options.read && described.length === 1 ? described[0] : null;
      if (selected && options.scroll && selected.visible && selected.enabled) {
        lookup(selected.ref).scrollIntoView({block:'center',inline:'center'});
        selected = describe(lookup(selected.ref));
      }
      if (selected && (selected.actionable || options.read)) return {...selected, selector:selectorFor(lookup(selected.ref)),
        x:selected.rect.x+selected.rect.width/2,y:selected.rect.y+selected.rect.height/2,
        width:selected.rect.width,height:selected.rect.height,found:true,
        match_count:matches.length, visible_match_count:visible.length};
      const dialog = matches[0]?.closest(dialogSelector);
      const available = controls(dialog || root).filter(el => visibility(el).visible);
      const candidates = available.slice(0, 10).map(describe);
      const code = !matches.length ? 'ELEMENT_NOT_FOUND' : !visible.length || (selected && !selected.visible) ? 'ELEMENT_HIDDEN' : selected && !selected.enabled ? 'ELEMENT_DISABLED' : selected?.occluded ? 'ELEMENT_OCCLUDED' : 'ELEMENT_AMBIGUOUS';
      return failure(code, 'Target cannot be selected uniquely for interaction; inspect matches and visible candidates', {
        selector:options.selector, region:options.region || 'page', match_count:matches.length, visible_match_count:visible.length,
        matches:described.slice(0, 10), matches_truncated:matches.length > 10, candidates,
        candidates_total:available.length, candidates_truncated:available.length > 10,
        next_action:'Read region details; use a visible ref or scope the selector to one dialog.'});
    }
    if (options.region && !options.feedback) {
      const all = controls(root).map(describe), filtered = options.include_hidden ? all : all.filter(x => x.visible);
      return {view:'details', scope:'main-document', region_id:options.region, document_visibility:document.visibilityState,
        dialog:root.matches(dialogSelector) ? dialogSummary(root) : null,
        controls:page(filtered), hidden_count:all.filter(x => !x.visible).length};
    }
    const dialogs = Array.from(document.querySelectorAll(dialogSelector));
    if (options.feedback) {
      const visibleDialogs = dialogs.filter(el => visibility(el).visible);
      const focusedDialog = document.activeElement?.closest(dialogSelector);
      const relevant = options.region && options.region !== 'page' ? root : focusedDialog || visibleDialogs.at(-1);
      return {view:'feedback',url:location.href,readyState:document.readyState,document_visibility:document.visibilityState,
        dialogs_total:dialogs.length,dialogs:page(visibleDialogs.map(dialogSummary)),
        region_id:relevant ? ref(relevant) : null,
        focus:document.activeElement && document.activeElement !== document.body ? describe(document.activeElement) : null,
        controls:page(relevant ? controls(relevant).map(describe).filter(x => x.visible && (x.label || x.editable)).sort((a,b) => Number(b.editable)-Number(a.editable)) : []),
        notices:page(Array.from(document.querySelectorAll('[role=alert],[role=status]')).filter(el => visibility(el).visible).map(el => short(el.innerText,200)))};
    }
    const regions = [...dialogs, ...Array.from(document.querySelectorAll('main,[role=main],form')).filter(el => !el.closest(dialogSelector))];
    const unique = Array.from(new Set(regions));
    const regionItems = unique.map(el => {
      const state = visibility(el), list = controls(el), isDialog = el.matches(dialogSelector);
      return {region_id:ref(el), kind:isDialog ? 'dialog' : el.tagName.toLowerCase(),
        title:short(el.getAttribute('aria-label')) || short((el.getAttribute('aria-labelledby') || '').split(/\s+/).map(id => document.getElementById(id)?.textContent || '').join(' ')) || short(el.querySelector('h1,h2,h3,[role=heading]')?.textContent) || (isDialog ? 'Dialog' : 'Page region'),
        visible:state.visible, hidden_reason:state.hidden_reason, control_count:list.length,
        visible_control_count:list.filter(x => visibility(x).visible).length,
        ...(isDialog ? dialogSummary(el) : {})};
    }).sort((a,b) => Number(b.visible)-Number(a.visible) || Number(b.kind === 'dialog')-Number(a.kind === 'dialog'));
    const ordinary = controls(document.body).filter(el => !el.closest(dialogSelector) && visibility(el).visible);
    const grouped = new Map();
    for (const el of ordinary) {
      const name = label(el), key = [el.tagName,el.getAttribute('role'),el.getAttribute('type'),name].join('|');
      if (grouped.has(key)) grouped.get(key).count++;
      else grouped.set(key, {label:name,tag:el.tagName.toLowerCase(),count:1});
    }
    const summary = Array.from(grouped.values());
    return {view:'overview',scope:'main-document',frame_count:document.querySelectorAll('iframe,frame').length,url:location.href,title:document.title,readyState:document.readyState,
      document_visibility:document.visibilityState, focused:document.hasFocus(),
      focus:document.activeElement && document.activeElement !== document.body ? describe(document.activeElement) : null,
      dialogs_total:dialogs.length,regions:page(regionItems),
      page_controls:{...page(summary),matched_total:ordinary.length,unique_total:summary.length,details_region:'page'},
      notices:page(Array.from(document.querySelectorAll('[role=alert],[role=status]')).filter(el => visibility(el).visible).map(el => short(el.innerText,200)))};
  } catch (error) { return failure(error.code || 'INVALID_SELECTOR', String(error.message || error)); }
}

function getTabSnapshotState(tabId) {
  let state = tabSnapshotStates.get(tabId);
  if (!state) {
    state = {epoch: 1};
    tabSnapshotStates.set(tabId, state);
  }
  return state;
}

function invalidateTabSnapshots(tabId, reason = "unknown") {
  const state = getTabSnapshotState(tabId);
  state.epoch += 1;
  for (const [snapshotId, entry] of snapshotCache.entries()) {
    if (entry.tabId === tabId) snapshotCache.delete(snapshotId);
  }
  console.debug("DOM snapshot cache invalidated", {tabId, reason, epoch: state.epoch});
}

function decodeAttributes(attributeIndexes, strings) {
  const attributes = {};
  if (!Array.isArray(attributeIndexes)) return attributes;
  for (let offset = 0; offset + 1 < attributeIndexes.length; offset += 2) {
    const name = strings[attributeIndexes[offset]];
    const value = strings[attributeIndexes[offset + 1]];
    if (typeof name === "string" && Object.keys(attributes).length < 32) attributes[name] = String(value ?? "");
  }
  return attributes;
}

function implicitRole(tagName, attributes) {
  if (attributes.role) return attributes.role;
  if (tagName === "BUTTON") return "button";
  if (tagName === "A") return "link";
  if (tagName === "SELECT") return "combobox";
  if (tagName === "TEXTAREA") return "textbox";
  if (tagName === "INPUT") {
    if (attributes.type === "checkbox") return "checkbox";
    if (attributes.type === "radio") return "radio";
    return "textbox";
  }
  return "";
}

function buildSnapshotNodes(rawSnapshot) {
  const strings = Array.isArray(rawSnapshot?.strings) ? rawSnapshot.strings : [];
  const documentData = rawSnapshot?.documents?.[0];
  const nodes = documentData?.nodes;
  const layout = documentData?.layout;
  if (!nodes || !Array.isArray(nodes.backendNodeId) || !layout) return [];

  const layoutByNodeIndex = new Map();
  if (Array.isArray(layout.nodeIndex) && Array.isArray(layout.bounds)) {
    for (let index = 0; index < layout.nodeIndex.length; index += 1) {
      layoutByNodeIndex.set(layout.nodeIndex[index], layout.bounds[index]);
    }
  }
  const childrenByParent = new Map();
  for (let index = 0; index < nodes.parentIndex.length; index += 1) {
    const parent = nodes.parentIndex[index];
    if (!childrenByParent.has(parent)) childrenByParent.set(parent, []);
    childrenByParent.get(parent).push(index);
  }
  const textMemo = new Map();
  const textForNode = (nodeIndex, visiting = new Set()) => {
    if (!Number.isInteger(nodeIndex) || nodeIndex < 0 || nodeIndex >= nodes.nodeType.length) return "";
    if (textMemo.has(nodeIndex)) return textMemo.get(nodeIndex);
    // DOMSnapshot is expected to be a tree, but malformed/partial snapshots
    // from a changing document must not block the service worker forever.
    if (visiting.has(nodeIndex)) return "";
    visiting.add(nodeIndex);
    const nodeType = nodes.nodeType[nodeIndex];
    let value = nodeType === 3 && Number.isInteger(nodes.nodeValue[nodeIndex]) ? String(strings[nodes.nodeValue[nodeIndex]] || "") : "";
    for (const childIndex of (childrenByParent.get(nodeIndex) || []).slice(0, 256)) value += ` ${textForNode(childIndex, visiting)}`;
    visiting.delete(nodeIndex);
    value = value.replace(/\s+/g, " ").trim().slice(0, 500);
    textMemo.set(nodeIndex, value);
    return value;
  };

  const clickable = new Set(nodes.isClickable?.index || []);
  const result = [];
  const limit = Math.min(nodes.backendNodeId.length, MAX_SNAPSHOT_NODES);
  for (let index = 0; index < limit; index += 1) {
    if (nodes.nodeType[index] !== 1) continue;
    const tagName = String(strings[nodes.nodeName[index]] || "").toUpperCase();
    const attributes = decodeAttributes(nodes.attributes?.[index], strings);
    if (tagName === "INPUT" && attributes.type?.toLowerCase() === "password") delete attributes.value;
    const boundsArray = layoutByNodeIndex.get(index);
    const bounds = Array.isArray(boundsArray) && boundsArray.length >= 4
      ? {x: boundsArray[0], y: boundsArray[1], width: boundsArray[2], height: boundsArray[3]}
      : null;
    const visible = Boolean(bounds && bounds.width > 0 && bounds.height > 0);
    const parentIndex = nodes.parentIndex[index];
    const parentBackendNodeId = Number.isInteger(parentIndex) && parentIndex >= 0 ? nodes.backendNodeId[parentIndex] : null;
    const selectorHint = attributes["data-testid"] ? `[data-testid=${JSON.stringify(attributes["data-testid"])}]` : (attributes.id ? `#${attributes.id}` : null);
    const editable = tagName === "TEXTAREA" || (tagName === "INPUT" && !["checkbox", "radio", "button", "submit"].includes(attributes.type)) || attributes.contenteditable === "true";
    // Keep the snapshot useful for an agent without retaining every hidden
    // framework node. Interactive/editable elements remain available even
    // when their current layout has no box (for example a hidden input).
    if (!visible && !clickable.has(index) && !editable) continue;
    result.push({
      node_index: index,
      backend_node_id: nodes.backendNodeId[index],
      parent_backend_node_id: parentBackendNodeId,
      tag_name: tagName,
      role: implicitRole(tagName, attributes),
      text: textForNode(index),
      attributes,
      bounds,
      visible,
      enabled: !Object.prototype.hasOwnProperty.call(attributes, "disabled"),
      editable,
      clickable: clickable.has(index),
      selector_hint: selectorHint
    });
  }
  return result;
}

async function captureDomSnapshot(tab, force = false) {
  const state = getTabSnapshotState(tab.id);
  const now = Date.now();
  const cached = state.snapshotId ? snapshotCache.get(state.snapshotId) : null;
  if (!force && cached && cached.url === (tab.url || "") && now - cached.createdAt < SNAPSHOT_TTL_MS) return cached.snapshot;

  // Large enterprise inbox pages can make DOMSnapshot hang in Chrome. Bound the
  // capture independently so this optional discovery aid never blocks all
  // subsequent browser actions in this session.
  const rawSnapshot = await sendCdp(tab.id, "DOMSnapshot.captureSnapshot", {computedStyles: []}, 8000);
  const snapshotId = `snap:${tab.id}:${++nextSnapshotNumber}`;
  const snapshot = {
    snapshot_id: snapshotId,
    tab_id: tab.id,
    url: tab.url || "",
    captured_at: new Date(now).toISOString(),
    document_epoch: state.epoch,
    nodes: buildSnapshotNodes(rawSnapshot)
  };
  const entry = {snapshotId, tabId: tab.id, url: snapshot.url, epoch: state.epoch, createdAt: now, snapshot, nodeIds: new Set(snapshot.nodes.map((node) => node.backend_node_id))};
  if (state.snapshotId) snapshotCache.delete(state.snapshotId);
  state.snapshotId = snapshotId;
  snapshotCache.set(snapshotId, entry);
  return snapshot;
}

function requireSnapshotEntry(tab, message) {
  const snapshotId = String(message.snapshot_id || "");
  const backendNodeId = Number(message.backend_node_id);
  const entry = snapshotCache.get(snapshotId);
  const state = getTabSnapshotState(tab.id);
  if (!entry || entry.tabId !== tab.id || entry.epoch !== state.epoch || entry.url !== (tab.url || "") || Date.now() - entry.createdAt >= SNAPSHOT_TTL_MS) {
    throw new BrowserActionError("DOM snapshot is stale or unknown", "SNAPSHOT_STALE", {snapshot_id: snapshotId, tab_id: tab.id});
  }
  if (!Number.isInteger(backendNodeId) || !entry.nodeIds.has(backendNodeId)) {
    throw new BrowserActionError("backendNodeId is not present in the snapshot", "NODE_NOT_FOUND", {snapshot_id: snapshotId, backend_node_id: backendNodeId});
  }
  return {entry, backendNodeId};
}

async function getState(tab) {
  const snapshot = await captureDomSnapshot(tab);
  let screenshot = null;
  try {
    screenshot = await captureScreenshot(tab.id, "jpeg");
  } catch (error) {
    screenshot = {error: String(error?.message || error)};
  }
  return {tabId: tab.id, url: tab.url || "", title: tab.title || "", snapshot, screenshot};
}

async function requestDomDocument(tabId) {
  const documentResult = await sendCdp(tabId, "DOM.getDocument", {depth: -1, pierce: true});
  if (!documentResult?.root?.nodeId) {
    throw new BrowserActionError("CDP did not return a document before resolving backendNodeId", "DOM_NOT_READY");
  }
  return documentResult;
}

async function backendNodeCenter(tabId, backendNodeId) {
  // Chrome requires a document request before backend ids can be materialized
  // into short-lived frontend node ids for geometry or input operations.
  await requestDomDocument(tabId);
  const pushed = await sendCdp(tabId, "DOM.pushNodesByBackendIdsToFrontend", {backendNodeIds: [backendNodeId]});
  const nodeId = pushed?.nodeIds?.[0];
  if (!nodeId) throw new BrowserActionError("backendNodeId could not be resolved in the current document", "NODE_STALE", {backend_node_id: backendNodeId});
  try {
    await sendCdp(tabId, "DOM.scrollIntoViewIfNeeded", {nodeId});
  } catch {
    // Geometry can still be read for document types without scroll support.
  }
  try {
    const quadResult = await sendCdp(tabId, "DOM.getContentQuads", {nodeId});
    const quad = quadResult?.quads?.[0];
    if (Array.isArray(quad) && quad.length >= 8) {
      const xs = [quad[0], quad[2], quad[4], quad[6]];
      const ys = [quad[1], quad[3], quad[5], quad[7]];
      return {
        found: true,
        x: (Math.min(...xs) + Math.max(...xs)) / 2,
        y: (Math.min(...ys) + Math.max(...ys)) / 2,
        mode: "snapshot-backend-node",
        nodeId,
        backendNodeId
      };
    }
  } catch {
    // A detached or non-rendered node can reject getContentQuads. The box
    // model path below provides the same fallback as selector-based actions.
  }
  const boxResult = await sendCdp(tabId, "DOM.getBoxModel", {nodeId});
  const content = boxResult?.model?.content;
  if (Array.isArray(content) && content.length >= 8) {
    const xs = [content[0], content[2], content[4], content[6]];
    const ys = [content[1], content[3], content[5], content[7]];
    return {
      found: true,
      x: (Math.min(...xs) + Math.max(...xs)) / 2,
      y: (Math.min(...ys) + Math.max(...ys)) / 2,
      mode: "snapshot-backend-box-model",
      nodeId,
      backendNodeId
    };
  }
  throw new BrowserActionError("backendNodeId has no usable geometry", "NODE_NOT_VISIBLE", {backend_node_id: backendNodeId});
}

function normalizeLocatorSpecValue(value, depth = 0) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (depth > 4) throw new BrowserActionError("Locator composition is too deeply nested", "INVALID_LOCATOR");
  const framePath = Array.isArray(value.frame_path) ? value.frame_path.map(String) : [];
  const normalizeMatcher = (matcher) => {
    if (matcher && typeof matcher === "object" && !Array.isArray(matcher)) {
      if (matcher.kind === "regex") {
        const source = String(matcher.source || "");
        const flags = String(matcher.flags || "");
        if (!source || source.length > 4096 || !/^[dgimsuvy]*$/.test(flags)) throw new BrowserActionError("Invalid regex text matcher", "INVALID_LOCATOR");
        try { new RegExp(source, flags); } catch { throw new BrowserActionError("Invalid regex text matcher", "INVALID_LOCATOR"); }
        return {kind: "regex", source, flags};
      }
      if (matcher.kind === "string") return {kind: "string", value: String(matcher.value || "")};
    }
    return {kind: "string", value: String(matcher || "")};
  };
  const path = Array.isArray(value.path) ? value.path.map((step) => {
    const kind = String(step?.kind || "");
    return {
      kind,
      value: ["text", "label", "placeholder"].includes(kind) ? normalizeMatcher(step?.value) : String(step?.value || ""),
      name: step?.name == null ? null : normalizeMatcher(step.name),
      exact: Boolean(step?.exact)
    };
  }) : [];
  const unsupportedVisibilityPseudo = path.some((step) => step.kind === "css" && /:(?:visible|hidden)\b/i.test(step.value));
  if (unsupportedVisibilityPseudo || framePath.some((selector) => /:(?:visible|hidden)\b/i.test(selector))) {
    throw new BrowserActionError(
      "CSS :visible/:hidden are not browser selectors; use locator(...).filter({visible:true|false})",
      "UNSUPPORTED_SELECTOR_PSEUDO"
    );
  }
  const allowedKinds = new Set(["css", "role", "text", "label", "placeholder", "testid"]);
  if (framePath.length > 8 || path.length === 0 || path.length > 16 ||
      framePath.some((item) => !item || item.length > 4096) ||
      path.some((step) => !allowedKinds.has(step.kind) || step.value == null || (typeof step.value === "string" && (!step.value || step.value.length > 4096)))) {
    throw new BrowserActionError("Invalid locator_spec", "INVALID_LOCATOR");
  }
  return {
    frame_path: framePath,
    path,
    has_text: value.has_text == null ? null : normalizeMatcher(value.has_text),
    has_not_text: value.has_not_text == null ? null : normalizeMatcher(value.has_not_text),
    visible: typeof value.visible === "boolean" ? value.visible : null,
    has: value.has == null ? null : normalizeLocatorSpecValue(value.has, depth + 1),
    has_not: value.has_not == null ? null : normalizeLocatorSpecValue(value.has_not, depth + 1),
    and: value.and == null ? null : normalizeLocatorSpecValue(value.and, depth + 1),
    or: value.or == null ? null : normalizeLocatorSpecValue(value.or, depth + 1),
    within: value.within == null ? null : normalizeLocatorSpecValue(value.within, depth + 1)
  };
}

function normalizeLocatorSpec(message) {
  return normalizeLocatorSpecValue(message?.locator_spec);
}

function locatorRuntimeSource(spec) {
  // This resolver is embedded into Runtime.evaluate. It deliberately handles
  // only deterministic selector semantics and open DOM surfaces; arbitrary
  // page JavaScript never enters the generated source.
  return `
    const locatorSpec = ${JSON.stringify(spec)};
    const normalize = (value) => String(value || "").replace(/\\s+/g, " ").trim().toLowerCase();
    const textMatches = (actual, matcher, exact) => {
      if (matcher?.kind === "regex") {
        try { return new RegExp(matcher.source, matcher.flags).test(String(actual || "")); } catch { return false; }
      }
      const wanted = matcher?.kind === "string" ? matcher.value : matcher;
      return exact ? normalize(actual) === normalize(wanted) : normalize(actual).includes(normalize(wanted));
    };
    const roleOf = (element) => {
      const explicit = element.getAttribute("role");
      // This function is emitted inside a template string. Escape the
      // backslash for the generated page program; otherwise /\s+/ becomes
      // /s+/ and roles such as "status" are split into an empty string.
      if (explicit) return explicit.split(/\\s+/)[0];
      const type = String(element.type || "").toLowerCase();
      return ({A:"link",AREA:"link",BUTTON:"button",SELECT:element.multiple?"listbox":"combobox",TEXTAREA:"textbox",IMG:"img",SUMMARY:"button",PROGRESS:"progressbar",METER:"meter",TABLE:"table",UL:"list",OL:"list",LI:"listitem",NAV:"navigation",MAIN:"main",FORM:"form"}[element.tagName] ||
        (element.tagName === "INPUT" ? ({checkbox:"checkbox",radio:"radio",button:"button",submit:"button",reset:"button",range:"slider",number:"spinbutton",search:"searchbox"}[type] || "textbox") : ""));
    };
    const deepAll = (root, selector) => {
      const found = [];
      const visit = (scope) => {
        let matches = [];
        try { matches = Array.from(scope.querySelectorAll(selector)); } catch { return; }
        found.push(...matches);
        let descendants = [];
        try { descendants = Array.from(scope.querySelectorAll("*")); } catch { return; }
        for (const descendant of descendants) if (descendant.shadowRoot) visit(descendant.shadowRoot);
      };
      visit(root);
      return Array.from(new Set(found));
    };
    const accessibleName = (element) => {
      const aria = element.getAttribute("aria-label");
      if (aria) return aria;
      const labelledBy = element.getAttribute("aria-labelledby");
      if (labelledBy) {
        const value = labelledBy.split(/\\s+/).map((id) => element.ownerDocument.getElementById(id)?.innerText || "").join(" ").trim();
        if (value) return value;
      }
      if (element.labels?.length) return Array.from(element.labels).map((label) => label.innerText || label.textContent || "").join(" ");
      if (element.tagName === "IMG" || element.tagName === "AREA") return element.getAttribute("alt") || element.getAttribute("title") || "";
      if (element.tagName === "INPUT" && ["button", "submit", "reset"].includes(String(element.type).toLowerCase())) return element.value || element.getAttribute("title") || "";
      return element.getAttribute("title") || element.innerText || element.textContent || element.value || element.getAttribute("placeholder") || "";
    };
    const matchesStep = (element, step) => {
      if (step.kind === "css") return true;
      if (step.kind === "role") return roleOf(element) === step.value && (step.name == null || textMatches(accessibleName(element), step.name, step.exact));
      if (step.kind === "text") return textMatches(element.innerText || element.textContent || "", step.value, step.exact);
      if (step.kind === "label") {
        const labelled = Boolean(element.labels?.length || element.getAttribute("aria-label") || element.getAttribute("aria-labelledby"));
        return labelled && textMatches(accessibleName(element), step.value, step.exact);
      }
      if (step.kind === "placeholder") return textMatches(element.getAttribute("placeholder") || "", step.value, step.exact);
      if (step.kind === "testid") return (element.getAttribute("data-testid") || "") === step.value;
      return false;
    };
    const resolveStep = (scope, step) => {
      let candidates = deepAll(scope, step.kind === "css" ? step.value : "*");
      if (step.kind !== "css") candidates = candidates.filter((element) => matchesStep(element, step));
      if (step.kind === "text") candidates = candidates.filter((element) => !deepAll(element, "*").some((child) => matchesStep(child, step)));
      return candidates;
    };
    const resolveFrame = (spec) => {
      let frameDocument = document;
      let offsetX = 0;
      let offsetY = 0;
      for (const frameSelector of spec.frame_path) {
        const frame = deepAll(frameDocument, frameSelector)[0];
        if (!frame) return {error:"FRAME_NOT_FOUND", document:null, offsetX, offsetY};
        const frameRect = frame.getBoundingClientRect();
        offsetX += frameRect.left + (frame.clientLeft || 0);
        offsetY += frameRect.top + (frame.clientTop || 0);
        try { frameDocument = frame.contentDocument; } catch { frameDocument = null; }
        if (!frameDocument) return {error:"CROSS_ORIGIN_FRAME", document:null, offsetX, offsetY};
      }
      return {error:null, document:frameDocument, offsetX, offsetY};
    };
    const resolveSpec = (spec, relativeRoot = null) => {
      if (spec.within) {
        const parents = resolveSpec(spec.within, relativeRoot);
        if (parents.error) return parents;
        const nestedSpec = {...spec, within:null, frame_path:[]};
        const matches = Array.from(new Set(parents.matches.flatMap((parent) => resolveSpec(nestedSpec, parent).matches)));
        return {matches, error:null, offsetX:parents.offsetX, offsetY:parents.offsetY};
      }
      if (relativeRoot && spec.frame_path.length) return {matches:[], error:"INVALID_RELATIVE_FRAME", offsetX:0, offsetY:0};
      const frame = relativeRoot ? {error:null, document:relativeRoot, offsetX:0, offsetY:0} : resolveFrame(spec);
      if (frame.error) return {matches:[], error:frame.error, offsetX:frame.offsetX, offsetY:frame.offsetY};
      let scopes = [frame.document];
      for (const step of spec.path) scopes = Array.from(new Set(scopes.flatMap((scope) => resolveStep(scope, step))));
      let matches = scopes.filter((element) => {
        const rect = element.getBoundingClientRect();
        const view = element.ownerDocument.defaultView;
        const style = view.getComputedStyle(element);
        const visible = rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
        const text = element.innerText || element.textContent || "";
        if (spec.has_text != null && !textMatches(text, spec.has_text, false)) return false;
        if (spec.has_not_text != null && textMatches(text, spec.has_not_text, false)) return false;
        if (spec.visible != null && spec.visible !== visible) return false;
        if (spec.has && resolveSpec(spec.has, element).matches.length === 0) return false;
        if (spec.has_not && resolveSpec(spec.has_not, element).matches.length > 0) return false;
        return true;
      });
      if (spec.and) {
        const other = new Set(resolveSpec(spec.and).matches);
        matches = matches.filter((element) => other.has(element));
      }
      if (spec.or) {
        matches = Array.from(new Set([...matches, ...resolveSpec(spec.or).matches]));
      }
      return {matches, error:null, offsetX:frame.offsetX, offsetY:frame.offsetY};
    };
    const locatorResult = resolveSpec(locatorSpec);
    const locatorDocument = document;
    const locatorOffsetX = locatorResult.offsetX;
    const locatorOffsetY = locatorResult.offsetY;
    const locatorFrameError = locatorResult.error;
    const locatorMatches = locatorResult.matches;
  `;
}

function locatorExpression(message, body) {
  const spec = normalizeLocatorSpec(message);
  if (!spec) return null;
  const index = Number.isInteger(message.locator_index) ? message.locator_index : 0;
  return `(() => {${locatorRuntimeSource(spec)}
    if (locatorFrameError) return {found:false, error:locatorFrameError};
    const element = locatorMatches[${index}];
    if (!element) return {found:false};
    ${body}
  })()`;
}

async function inspectTab(tabId, options) {
  const response = await sendCdp(tabId, "Runtime.evaluate", {
    expression: `(${inspectPage.toString()})(${JSON.stringify(options)})`,
    returnByValue: true
  });
  if (response?.exceptionDetails) throw new BrowserActionError("Page inspection failed", "OBSERVATION_FAILED");
  const value = cdpValue(response);
  if (value?.error) throw new BrowserActionError(value.error.message, value.error.code, value.error.data);
  return value;
}

async function selectorCenter(tabId, selector, selectorIndex, region) {
  if (typeof selector !== "string" || selector.length === 0 || selector.length > 4096) {
    throw new Error("selector must be a non-empty string up to 4096 characters");
  }
  return inspectTab(tabId, {mode:"resolve", scroll:true, selector, index:selectorIndex, region});
}

// Runs inside a page's isolated world for all three locator types. Keep fill
// verification here, before redaction and clipping for public read responses.
function fieldState(element, operation, expected) {
  if (!element?.isConnected || element.nodeType !== 1) return {found:false};
  const sensitive = element.matches('input[type=password]');
  if (operation === 'input') {
    const editable = !element.readOnly && !element.matches(':disabled,[aria-disabled=true]') &&
      (element.isContentEditable || element.tagName === 'TEXTAREA' ||
        (element.tagName === 'INPUT' && /^(?:text|search|email|url|tel|number|password)$/.test(element.type)));
    // Terminal emulators usually consume keydown on a hidden helper textarea.
    const terminal = element.closest('.xterm,.xterm-helper-textarea,.terminal,[role=application],.monaco-editor,.ace_editor');
    return {found:true, editable, focused:element.getRootNode().activeElement === element,
      plain:editable && !terminal};
  }

  const value = 'value' in element ? String(element.value) : null;
  if (operation === 'verify') {
    const actual = value ?? element.innerText ?? element.textContent ?? '';
    const normalized = element.tagName === 'TEXTAREA' || element.isContentEditable
      ? expected.replace(/\r\n?/g, '\n') : expected;
    // A protected browser fill can look blank to page code. Don't turn a
    // value we cannot inspect into a false assurance or a request to retry.
    const verified = sensitive && !actual && expected ? null : actual === normalized;
    return {found:true, verified};
  }

  let autofilled = false;
  try { autofilled = element.matches(':-webkit-autofill'); } catch {}
  const filled = autofilled || Boolean(value);
  const credentialState = !sensitive ? null : filled ? 'filled' :
    element.matches(':placeholder-shown') ? 'empty' : 'unknown';
  const text = sensitive ? '' : String(element.innerText ?? element.textContent ?? '');
  const publicValue = sensitive ? null : value;
  const limit = 5000;
  const textTruncated = text.length > limit;
  const valueTruncated = publicValue !== null && publicValue.length > limit;
  return {
    found:true, tagName:element.tagName,
    text:text.slice(0, limit), textLength:text.length, textTruncated,
    value:publicValue?.slice(0, limit) ?? null, valueLength:publicValue?.length ?? null, valueTruncated,
    truncated:textTruncated || valueTruncated, sensitive, filled, autofilled, credentialState,
    checked:'checked' in element ? Boolean(element.checked) : null,
    enabled:!element.disabled && element.getAttribute('aria-disabled') !== 'true',
    attributes:Object.fromEntries(Array.from(element.attributes)
      .filter(item => !(sensitive && item.name === 'value'))
      .slice(0, 64).map(item => [item.name, item.value.slice(0, limit)]))
  };
}

async function readBackendNode(tabId, backendNodeId, operation, expected) {
  const executionContextId = await ensureIsolatedExecutionContext(tabId);
  const resolved = await sendCdp(tabId, "DOM.resolveNode", {backendNodeId, executionContextId});
  const objectId = resolved?.object?.objectId;
  if (!objectId) throw new BrowserActionError("Snapshot node is unavailable", "NODE_STALE", {backend_node_id:backendNodeId});
  try {
    const result = await sendCdp(tabId, "Runtime.callFunctionOn", {
      objectId,
      functionDeclaration:"function(op,expected){return ("+fieldState.toString()+")(this,op,expected)}",
      arguments:[{value:operation}, {value:expected ?? null}], returnByValue:true
    });
    const value = cdpValue(result);
    if (!value?.found) throw new BrowserActionError("Snapshot node is no longer attached", "NODE_STALE", {backend_node_id:backendNodeId});
    return {...value, backendNodeId};
  } finally {
    await sendCdp(tabId, "Runtime.releaseObject", {objectId}).catch(() => {});
  }
}

async function readElement(tab, message, operation = 'read', expected = null) {
  if (message.snapshot_id !== undefined || message.backend_node_id !== undefined) {
    const {backendNodeId} = requireSnapshotEntry(tab, message);
    return readBackendNode(tab.id, backendNodeId, operation, expected);
  }
  const target = message.locator_spec ? await prepareLocatorTarget(tab.id, message) : null;
  const body = "return (" + fieldState.toString() + ")(element," + JSON.stringify(operation) + "," + JSON.stringify(expected) + ")";
  let expression, selection;
  if (target) {
    expression = locatorExpression({...message,locator_spec:target.spec}, body);
  } else {
    if (typeof message.selector !== 'string' || !message.selector) {
      throw new BrowserActionError("read requires a locator or selector", "INVALID_PARAMS");
    }
    let ref = message.selector;
    if (operation === 'read' || !ref.startsWith('@')) {
      selection = await inspectTab(tab.id, {mode:'resolve', read:true, selector:ref, region:message.region, index:message.selector_index});
      ref = selection.ref;
    }
    // Keep the resolved node identity. Re-querying an nth-of-type path could
    // verify or read a replacement field after a list re-render.
    expression = "(() => { const element = globalThis.__browserControlRefs?.nodes.get(" + JSON.stringify(ref) + ")?.deref();" + body + "})()";
  }
  const result = await sendCdpSession(tab.id, target?.sessionId, "Runtime.evaluate", {
    expression, ...(target?.contextId == null ? {} : {contextId:target.contextId}), returnByValue:true
  });
  const value = cdpValue(result);
  if (!value?.found) throw new BrowserActionError("Input or read target is no longer available", target ? "LOCATOR_NOT_FOUND" : "REFERENCE_STALE");
  return selection && operation === 'read' ? {...value, selection} : value;
}

async function focusActionTarget(tab, message) {
  let center;
  if (message.locator_spec) center = await locatorCenter(tab.id, message);
  else if (message.snapshot_id !== undefined || message.backend_node_id !== undefined) {
    const {backendNodeId} = requireSnapshotEntry(tab, message);
    center = await backendNodeCenter(tab.id, backendNodeId);
  } else if (message.selector) center = await selectorCenter(tab.id, message.selector, message.selector_index, message.region);
  else return null;
  if (message.replace) {
    const state = await readElement(tab, center.ref ? {selector:center.ref} : message, 'input');
    if (!state.editable) throw new BrowserActionError("Replacement requires an editable field", "NOT_EDITABLE");
  }
  const click = await clickAt(tab.id, center.x, center.y, "left", 1, 0, message.require);
  return {...center, click};
}

async function typeText(tab, message) {
  if (typeof message.text !== 'string' || message.text.length > MAX_MESSAGE_TEXT_LENGTH) {
    throw new BrowserActionError('Invalid text length or type', 'INVALID_PARAMS');
  }
  const timings = {};
  const target = await timedStep(timings, 'locate_focus_ms', () => focusActionTarget(tab, message));
  const field = target?.ref ? {selector:target.ref} : message;
  if (message.replace) {
    if (!target) throw new BrowserActionError("Replacement requires a target field", "INVALID_PARAMS");
    const state = await readElement(tab, field, 'input');
    if (!state.focused || !state.editable) throw new BrowserActionError("Replacement target lost focus; no input sent", "TARGET_NOT_FOCUSED");
  }
  await checkRequiredText(tab.id, message.require);
  await timedStep(timings, 'input_ms', async () => {
    if (message.replace) {
      await press(tab, {key:'Control+A'});
      if (!message.text) return press(tab, {key:'Backspace'});
    }
    await sendCdp(tab.id, 'Input.insertText', {text:message.text});
  });
  let verified = false;
  if (message.replace) {
    const state = await readElement(tab, field, 'verify', message.text);
    if (state.verified === false) {
      throw new BrowserActionError("Value differs after replacement; inspect the field before retrying", "FILL_VALUE_MISMATCH");
    }
    verified = state.verified === true;
  }
  return {textLength:message.text.length, replaced:Boolean(message.replace), verified, inputTrust:'cdp', target, timings};
}

async function timedStep(timings, name, operation) {
  const start = performance.now();
  try { return await operation(); }
  catch (error) {
    error.data = {...(error.data || {}),timings};
    throw error;
  } finally { timings[name] = Math.round((performance.now()-start)*100)/100; }
}

async function locatorCenter(tabId, message) {
  const target = await prepareLocatorTarget(tabId, message);
  const targetMessage = {...message, locator_spec: target.spec};
  const expression = locatorExpression(targetMessage, `
    const matchedElement = element;
    const safeLabel = el => el.matches("input[type=password]") ? "" : String(el.innerText || el.value || "").slice(0,200);
    const retargetMode = ${JSON.stringify(message.retarget || "matched")};
    const roleIsActionable = (candidate) => /^(?:button|link|menuitem|option|tab|treeitem|row)$/.test(String(roleOf(candidate) || ""));
    const explicitlyActionable = (candidate) => {
      const style = candidate.ownerDocument.defaultView.getComputedStyle(candidate);
      return candidate.matches("a,button,input,select,textarea,summary,[onclick],[tabindex]") ||
        roleIsActionable(candidate) || typeof candidate.onclick === "function" || style.cursor === "pointer";
    };
    const visibleAncestors = [];
    for (let candidate = matchedElement.parentElement, depth = 1; candidate && depth <= 8; candidate = candidate.parentElement, depth++) {
      if (["HTML", "BODY"].includes(candidate.tagName)) break;
      const candidateRect = candidate.getBoundingClientRect();
      const candidateStyle = candidate.ownerDocument.defaultView.getComputedStyle(candidate);
      if (candidateRect.width > 0 && candidateRect.height > 0 && candidateStyle.display !== "none" && candidateStyle.visibility !== "hidden") {
        visibleAncestors.push({candidate, depth, rect:candidateRect, actionable:explicitlyActionable(candidate)});
      }
    }
    const matchedRect = matchedElement.getBoundingClientRect();
    const actionableAncestor = visibleAncestors.find((item) => item.actionable);
    const rowAncestor = visibleAncestors.find((item) => item.rect.height >= 20 && item.rect.height <= 120 &&
      item.rect.width >= Math.max(240, matchedRect.width * 1.25) &&
      String(item.candidate.innerText || item.candidate.textContent || "").length <= 5000);
    const selected = retargetMode === "row" ? rowAncestor :
      (retargetMode === "nearest-actionable" ? (actionableAncestor || rowAncestor) : null);
    const targetElement = selected?.candidate || matchedElement;
    targetElement.scrollIntoView({block:"center", inline:"center"});
    const rect = targetElement.getBoundingClientRect();
    return {found:true, x:rect.left + rect.width / 2, y:rect.top + rect.height / 2,
      width:rect.width, height:rect.height, tagName:targetElement.tagName,
      text:safeLabel(targetElement), mode:"runtime-locator-spec",
      retargetMode, retargeted:targetElement !== matchedElement,
      matched:{tagName:matchedElement.tagName, text:safeLabel(matchedElement),
        rect:{x:matchedRect.x,y:matchedRect.y,width:matchedRect.width,height:matchedRect.height}},
      ancestorDepth:selected?.depth || 0};
  `);
  const result = await sendCdpSession(tabId, target.sessionId, "Runtime.evaluate", {
    expression,
    ...(target.contextId == null ? {} : {contextId: target.contextId}),
    returnByValue: true,
    awaitPromise: true
  });
  const value = cdpValue(result);
  if (value?.error === "CROSS_ORIGIN_FRAME") throw new BrowserActionError("Cross-origin frame requires CDP frame context", "CROSS_ORIGIN_FRAME");
  if (!value?.found) throw new BrowserActionError("Locator did not resolve to a visible element", "LOCATOR_NOT_FOUND");
  // Re-resolve owner rectangles after scrollIntoView because scrolling the
  // child can also move one of its frame owners in an ancestor viewport.
  const originalFramePath = normalizeLocatorSpec(message).frame_path || [];
  const freshTarget = originalFramePath.length ? await resolveFrameExecutionTarget(tabId, originalFramePath) : target;
  return {...value, x: value.x + freshTarget.offsetX, y: value.y + freshTarget.offsetY};
}

async function hitStackAtPoint(tabId, x, y) {
  const result = await sendCdp(tabId, "Runtime.evaluate", {
    expression: `(() => document.elementsFromPoint(${Number(x)}, ${Number(y)}).slice(0,8).map((element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return {tagName:element.tagName.toLowerCase(), id:String(element.id || "").slice(0,80),
        className:String(element.className || "").slice(0,160), role:element.getAttribute("role"),
        text:String(element.innerText || element.textContent || "").replace(/\\s+/g," ").trim().slice(0,200),
        cursor:style.cursor, pointerEvents:style.pointerEvents,
        rect:{x:rect.x,y:rect.y,width:rect.width,height:rect.height}};
    }))()`,
    returnByValue: true,
    awaitPromise: true
  });
  return cdpValue(result) || [];
}

async function checkRequiredText(tabId, condition) {
  if (condition === undefined) return;
  if (!condition || typeof condition.text !== "string" || !condition.text.trim() ||
      (condition.selector !== undefined && (typeof condition.selector !== "string" || !condition.selector.trim()))) {
    throw new BrowserActionError("Require non-empty text and an optional selector", "INVALID_PARAMS");
  }
  const state = await inspectTab(tabId, {mode:"require", selector:condition.selector, text:condition.text});
  if (!state.matched) {
    throw new BrowserActionError("Expected one visible label with the exact text; verify the current recipient or page", "PRECONDITION_FAILED",
      {tab_id:tabId, visible_count:state.visible_count});
  }
}

async function clickAt(tabId, x, y, button = "left", clickCount = 1, modifiers = 0, requireText) {
  const timings = {};
  await timedStep(timings,'viewport_ms',() => assertPointInViewport(tabId, x, y, "click"));
  const hitStack = await timedStep(timings,'hit_test_ms',() => hitStackAtPoint(tabId, x, y));
  const buttonBits = {left: 1, right: 2, middle: 4};
  const common = {x, y, button, clickCount, modifiers};
  await timedStep(timings,'cursor_state_ms',() => updateAutomationCursor(tabId, x, y, {click: true}));
  await checkRequiredText(tabId, requireText);
  await timedStep(timings,'mouse_down_ms',() => sendCdp(tabId, "Input.dispatchMouseEvent", {...common, type: "mousePressed", buttons: buttonBits[button] || 1}));
  // A synchronous alert/confirm/prompt can keep the mouseReleased CDP command
  // pending until the dialog is handled. Race the release against the Page
  // dialog event so Browser Client code can return from click(), inspect the
  // Dialog object, and accept or dismiss it without deadlocking the request.
  const dialogWaiter = createDialogOpenWaiter(tabId);
  const releasePromise = timedStep(timings,'mouse_up_ms',() => sendCdp(tabId, "Input.dispatchMouseEvent", {...common, type: "mouseReleased", buttons: 0}));
  const outcome = await Promise.race([
    releasePromise.then(() => "released"),
    dialogWaiter.promise.then((opened) => opened ? "dialog" : "wait-expired")
  ]);
  if (outcome === "wait-expired") await releasePromise;
  dialogWaiter.cancel();
  // Keep the unresolved release observed; it normally settles immediately
  // after handleJavaScriptDialog runs in the next Browser Client call.
  if (outcome === "dialog") releasePromise.catch(() => undefined);
  return {x, y, button, clickCount, dialogOpened: outcome === "dialog", hitStack, timings};
}

async function click(tab, message) {
  const dispatch = ({x,y}) => clickAt(tab.id, x, y, message.button || "left", message.click_count || 1, 0, message.require);
  if (message.locator_spec) {
    const center = await locatorCenter(tab.id, message);
    return {mode: "locator-spec-to-coordinate", target: center, click: await dispatch(center)};
  }
  if (message.snapshot_id !== undefined || message.backend_node_id !== undefined) {
    const {backendNodeId} = requireSnapshotEntry(tab, message);
    const center = await backendNodeCenter(tab.id, backendNodeId);
    return {mode: "snapshot-backend-node", target: center, click: await dispatch(center)};
  }
  if (message.selector) {
    const timings = {};
    const center = await timedStep(timings,'resolve_scroll_ms',() => selectorCenter(tab.id, message.selector, message.selector_index, message.region));
    return {mode: "selector-to-coordinate", target: center, timings, click: await dispatch(center)};
  }
  return {mode: "coordinate", click: await dispatch(message)};
}

async function selectOption(tab, message) {
  if ((!message.locator_spec && typeof message.selector !== "string") || !Array.isArray(message.values) || message.values.length === 0) {
    throw new Error("select requires a locator/selector and a non-empty values array");
  }
  const values = message.values.map((value) => String(value));
  if (!message.locator_spec) {
    const selected = await inspectTab(tab.id, {mode:"resolve", selector:message.selector, region:message.region, index:message.selector_index});
    message = {...message, selector:selected.selector, selector_index:0};
  }
  const target = message.locator_spec ? await prepareLocatorTarget(tab.id, message) : null;
  const locatorSelectExpression = target ? locatorExpression({...message, locator_spec: target.spec}, `
    if (element.tagName !== "SELECT") return {found:true, select:false};
    const rect=element.getBoundingClientRect();
    return {found:true,select:true,multiple:element.multiple,currentIndex:element.selectedIndex,
      options:Array.from(element.options).map((option,index)=>({index,value:option.value,label:option.label,selected:option.selected,disabled:option.disabled})),
      x:rect.left+rect.width/2,y:rect.top+rect.height/2};
  `) : null;
  const result = await sendCdpSession(tab.id, target?.sessionId, "Runtime.evaluate", {
    expression: locatorSelectExpression || `(() => {
      const element = document.querySelectorAll(${JSON.stringify(message.selector)})[${Number.isInteger(message.selector_index) ? message.selector_index : 0}];
      if (!element) return {found: false};
      if (element.tagName !== "SELECT") return {found: true, select: false};
      const rect=element.getBoundingClientRect();
      return {found:true,select:true,multiple:element.multiple,currentIndex:element.selectedIndex,
        options:Array.from(element.options).map((option,index)=>({index,value:option.value,label:option.label,selected:option.selected,disabled:option.disabled})),
        x:rect.left+rect.width/2,y:rect.top+rect.height/2};
    })()`,
    ...(target?.contextId == null ? {} : {contextId: target.contextId}),
    returnByValue: true,
    awaitPromise: true
  });
  const value = cdpValue(result);
  if (!value?.found) throw new Error(`No element matched selector: ${message.selector}`);
  if (!value.select) throw new Error(`Element is not a select: ${message.selector}`);
  if (value.multiple || values.length !== 1) {
    throw new BrowserActionError("Trusted multi-select input is not supported; use locator_evaluate only when the target accepts synthetic events", "MULTI_SELECT_TRUSTED_INPUT_UNSUPPORTED");
  }
  const option = value.options.find((candidate) => !candidate.disabled && (candidate.value === values[0] || candidate.label === values[0]));
  if (!option) throw new BrowserActionError(`No enabled option matched: ${values[0]}`, "OPTION_NOT_FOUND");
  if (!option.selected) {
    const center = message.locator_spec ? await locatorCenter(tab.id, message) : await selectorCenter(tab.id, message.selector, message.selector_index);
    await clickAt(tab.id, center.x, center.y);
    await press(tab, {key: "Home"});
    for (let index = 0; index < option.index; index += 1) await press(tab, {key: "ArrowDown"});
    await press(tab, {key: "Enter"});
  }
  const selected = await readElement(tab, message);
  return {found: true, select: true, values: [String(selected.value ?? values[0])], inputTrust: "cdp"};
}

async function setChecked(tab, message) {
  if ((!message.locator_spec && typeof message.selector !== "string") || typeof message.checked !== "boolean") {
    throw new Error("set_checked requires locator/selector and boolean checked");
  }
  let value = await readElement(tab, message);
  const inputType = String(value.attributes?.type || "").toLowerCase();
  if (!new Set(["checkbox", "radio"]).has(inputType)) throw new Error(`Element is not a checkbox or radio: ${message.selector || "locator"}`);
  if (inputType === "radio" && value.checked && !message.checked) {
    throw new BrowserActionError("A selected radio cannot be unchecked through trusted user input", "RADIO_UNCHECK_UNSUPPORTED");
  }
  if (Boolean(value.checked) !== message.checked) {
    await click(tab, message);
    value = await readElement(tab, message);
  }
  if (Boolean(value.checked) !== message.checked) throw new BrowserActionError("The control did not reach the requested checked state", "CHECKED_STATE_MISMATCH");
  return {found: true, checkbox: true, checked: Boolean(value.checked), inputTrust: "cdp"};
}

const KEY_ALIASES = {ENTER: "Enter", ESC: "Escape", ESCAPE: "Escape", TAB: "Tab", SPACE: " ", BACKSPACE: "Backspace", HOME: "Home", END: "End", ARROWUP: "ArrowUp", ARROWDOWN: "ArrowDown", ARROWLEFT: "ArrowLeft", ARROWRIGHT: "ArrowRight"};
const KEY_CODES = {Enter: ["Enter", 13], Escape: ["Escape", 27], Tab: ["Tab", 9], Backspace: ["Backspace", 8], Home: ["Home", 36], End: ["End", 35], ArrowUp: ["ArrowUp", 38], ArrowDown: ["ArrowDown", 40], ArrowLeft: ["ArrowLeft", 37], ArrowRight: ["ArrowRight", 39], " ": ["Space", 32]};
async function press(tab, message) {
  const rawKey = String(message.key || message.keys?.[0] || "");
  if (!rawKey) throw new Error("key is required");
  const parts = rawKey.split("+").filter(Boolean);
  const rawPrimaryKey = parts.pop() || rawKey;
  const key = KEY_ALIASES[rawPrimaryKey.toUpperCase()] || rawPrimaryKey;
  const modifierNames = new Set(parts.map((part) => part.toLowerCase()));
  const modifiers = (modifierNames.has("alt") ? 1 : 0) |
    (modifierNames.has("control") || modifierNames.has("ctrl") ? 2 : 0) |
    (modifierNames.has("meta") || modifierNames.has("command") ? 4 : 0) |
    (modifierNames.has("shift") ? 8 : 0);
  const letter = key.length === 1 && /[a-z]/i.test(key) ? key.toUpperCase() : null;
  const [code, virtualKeyCode] = letter ? [`Key${letter}`, letter.charCodeAt(0)] : (KEY_CODES[key] || [key, 0]);
  const selectAll = letter === "A" && Boolean(modifiers & (2 | 4));
  const commands = selectAll ? ["SelectAll"] : (key === "Backspace" ? ["DeleteBackward"] : []);
  const keyEvent = {key, code, modifiers, windowsVirtualKeyCode: virtualKeyCode, nativeVirtualKeyCode: virtualKeyCode};
  await sendCdp(tab.id, "Input.dispatchKeyEvent", {type: "keyDown", ...keyEvent, ...(commands.length ? {commands} : {})});
  await sendCdp(tab.id, "Input.dispatchKeyEvent", {type: "keyUp", ...keyEvent});
  return {key, modifiers};
}

// Chrome can restore a minimized window before tabs.onCreated runs. Intercept
// page requests *before* the default action, never try to refocus another app.
// The guard lives in the target document. CDP holds the only handle to its
// queue, so navigation cannot deliver a result from a replacement document.
function capturePageOpens(lifetime) {
  let notify;
  const signal = new Promise(resolve => { notify = resolve; });
  const pending = [];
  function record(request) {
    if (pending.length < 8) pending.push(request);
    notify("open");
  }
  const original = window.open;
  const descriptor = Object.getOwnPropertyDescriptor(window, "open");
  const isNew = target => {
    const name = String(target || "").trim();
    return name && !/^_(self|parent|top)$/i.test(name) && name !== window.name;
  };
  const enqueue = url => {
    if (pending.length >= 8) return;
    try {
      const destination = new URL(String(url), document.baseURI);
      if (url && /^https?:$/.test(destination.protocol)) {
        record({url:destination.href});
        return;
      }
    } catch {}
    record({blocked:"unsupported-url"});
  };
  function backgroundOpen(url, target) {
    if (target && !isNew(target)) return Reflect.apply(original, this, arguments);
    enqueue(url);
    // A real WindowProxy cannot be emulated. This matches a noopener open.
    return null;
  }
  function intercept(event) {
    if (!event.cancelable || event.defaultPrevented) return;
    const base = document.querySelector("base[target]")?.target;
    if (event.type === "submit") {
      const target = event.submitter?.getAttribute("formtarget") ?? event.target.getAttribute("target") ?? base;
      if (isNew(target)) {
        event.preventDefault();
        record({blocked:"form-target"});
      }
      return;
    }
    const link = event.composedPath().find(el => el.matches?.("a[href],area[href]"));
    if (!link || link.hasAttribute("download") || event.button > 1) return;
    if (isNew(link.getAttribute("target") ?? base) || event.button === 1 || event.ctrlKey || event.metaKey || event.shiftKey) {
      event.preventDefault();
      enqueue(link.href);
    }
  }
  const events = ["click","auxclick","submit"];
  // Let the site's own handlers cancel the link or replace it with window.open.
  // For a bubbling event stopped below window, also inspect it at that boundary.
  const controller = new AbortController();
  function watch(event) {
    for (const node of event.composedPath()) {
      if (node === window) break;
      node.addEventListener(event.type, e => {
        if (e === event && e.cancelBubble) intercept(e);
      }, {once:true, signal:controller.signal});
    }
  }
  function dispose() {
    clearTimeout(timer);
    controller.abort();
    if (window.open === backgroundOpen) {
      if (descriptor) Object.defineProperty(window, "open", descriptor);
      else delete window.open;
    }
    notify("closed");
    return pending;
  }
  const timer = setTimeout(dispose, lifetime);
  window.open = backgroundOpen;
  if (window.open !== backgroundOpen) {
    dispose();
    throw new Error("Cannot intercept this document");
  }
  const {signal:abort} = controller;
  window.addEventListener("pagehide", dispose, {once:true, signal:abort});
  if (document.hidden) document.addEventListener("visibilitychange", () => {
    if (!document.hidden) dispose();
  }, {signal:abort});
  for (const name of events) {
    window.addEventListener(name, watch, {capture:true, signal:abort});
    window.addEventListener(name, intercept, {signal:abort});
  }
  return {signal, dispose};
}

// Use the same frame as the locator, not every advertising/embedded frame.
// Never treat a coincidental chrome.tabs.onCreated event as the user's result.
async function watchBackgroundOpens(tab, message, timeout) {
  if (tab.active && (await chrome.windows.get(tab.windowId)).focused) return null;
  const path = message.locator_spec?.frame_path;
  let target = {};
  if (path?.length) {
    target = await resolveFrameExecutionTarget(tab.id, path);
  } else if (!message.selector && !message.locator_spec && Number.isFinite(message.x) && Number.isFinite(message.y)) {
    // A screenshot click can land in a subframe even without a locator.
    const hit = await sendCdp(tab.id,"DOM.getNodeForLocation", {x:Math.floor(message.x), y:Math.floor(message.y)});
    if (!hit.frameId) throw new BrowserActionError("Cannot identify the target frame", "FRAME_CONTEXT_NOT_FOUND");
    await ensureFrameDiscovery(tab.id);
    const context = await waitForFrameContext(tab.id, hit.frameId);
    target = {sessionId:context.sessionId, mainWorldId:context.contextId};
  }
  const send = (method, params, limit) => sendCdpSession(tab.id, target.sessionId, method, params, limit);
  const lifetime = timeout + 15000;
  const start = await send("Runtime.evaluate", {
    expression:"(" + capturePageOpens.toString() + ")(" + lifetime + ")", __mainWorld:true,
    ...(target.mainWorldId === undefined ? {} : {contextId:target.mainWorldId})
  });
  const objectId = start.result?.objectId;
  if (!objectId || start.exceptionDetails) {
    throw new BrowserActionError("Cannot protect the target document; no input sent", "BACKGROUND_GUARD_UNAVAILABLE");
  }
  const call = functionDeclaration => send("Runtime.callFunctionOn", {
    objectId, functionDeclaration, returnByValue:true, awaitPromise:true
  }, lifetime + 2000);
  // A top-level navigation destroys the handle; the replacement page must
  // never inherit a hook or accept pending opens from the previous page.
  const signal = call("function(){return this.signal}").then(cdpValue, () => "closed");
  async function finish() {
    try {
      const outcome = await call("function(){return this.dispose()}");
      const requests = cdpValue(outcome);
      if (outcome.exceptionDetails || !Array.isArray(requests)) return [{blocked:"capture-failed"}];
      return requests;
    } catch (error) {
      if (/context.*destroyed|cannot find context|cannot find object|no frame|no tab/i.test(error.message)) return [];
      return [{blocked:"capture-failed"}];
    } finally {
      void send("Runtime.releaseObject", {objectId}).catch(() => {});
    }
  }
  return {signal, finish};
}

async function openCapturedTabs(source, requests, remaining) {
  const blockedOpens = [];
  const created = [];
  for (const request of requests.slice(0,8)) {
    // Treat page-supplied URLs as untrusted, including in privileged tabs.create.
    if (typeof request?.url !== "string" || request.url.length > 65536) {
      blockedOpens.push(["form-target","capture-failed"].includes(request?.blocked) ? request.blocked : "unsupported-url");
      continue;
    }
    try {
      const url = new URL(request.url);
      if (!/^https?:$/.test(url.protocol) || url.username || url.password) {
        blockedOpens.push("unsupported-url");
        continue;
      }
      const tab = await chrome.tabs.create({windowId:source.windowId, active:false, openerTabId:source.id, url:url.href});
      created.push({id:tab.id, url:url.href});
      await markTaskTab(tab.id).catch(() => {});
      if (source.groupId >= 0 && tab.groupId !== source.groupId) {
        await chrome.tabs.group({groupId:source.groupId, tabIds:[tab.id]}).catch(() => {});
      }
    } catch { blockedOpens.push("open-failed"); }
  }
  const newTabs = await Promise.all(created.map(async child => {
    const ready = remaining > 0 && await waitForTabComplete(child.id, Math.min(remaining, 2000));
    const current = ready || await chrome.tabs.get(child.id).catch(() => null);
    return {
      id:child.id, title:current?.title || "", url:current?.pendingUrl || current?.url || child.url,
      windowId:source.windowId, active:current?.active, openerTabId:source.id,
      status:current?.status || "closed", ready:current?.status === "complete" && !current.pendingUrl
    };
  }));
  return {newTabs, ...(blockedOpens.length ? {blockedOpens} : {})};
}

// The page only signals dirtiness. Chrome may freeze/minimize a tab, so all
// deadlines and stability timers are owned by the extension worker.
function listenForChanges() {
  let dirty = false, wake;
  const events = ["input","change","readystatechange","transitionend","animationend","hashchange","popstate"];
  const observer = new MutationObserver(changed);
  function changed() {
    if (!wake) { dirty = true; return; }
    wake("mutation");
    wake = null;
  }
  observer.observe(document, {subtree:true, attributes:true, characterData:true, childList:true});
  for (const name of events) window.addEventListener(name, changed, true);
  return {
    next() {
      if (dirty) { dirty = false; return "mutation"; }
      return new Promise(resolve => { wake = resolve; });
    },
    stop() {
      observer.disconnect();
      for (const name of events) window.removeEventListener(name, changed, true);
      wake?.("closed");
    }
  };
}

async function watchDocument(tabId, timeout) {
  const result = await sendCdp(tabId, "Runtime.evaluate", {expression:"(" + listenForChanges.toString() + ")()"});
  const objectId = result.result?.objectId;
  if (!objectId || result.exceptionDetails) throw new BrowserActionError("Document not ready", "PAGE_NOT_READY");
  const call = method => sendCdp(tabId, "Runtime.callFunctionOn", {
    objectId, functionDeclaration:"function(){return this." + method + "()}", returnByValue:true, awaitPromise:true
  }, timeout + 4000);
  return {
    next: () => call("next").then(cdpValue, () => "navigating"),
    async stop() {
      await call("stop").catch(() => {});
      await sendCdp(tabId,"Runtime.releaseObject",{objectId}).catch(() => {});
    }
  };
}

function validateWait(condition) {
  if (!condition || ![condition.selector, condition.text, condition.url].some(value => typeof value === "string" && value.length)) {
    throw new BrowserActionError("Wait requires a selector, text or URL", "INVALID_PARAMS");
  }
  if (condition.state && !["visible","hidden","attached","detached","enabled"].includes(condition.state)) {
    throw new BrowserActionError("Unsupported wait state", "INVALID_PARAMS");
  }
}

async function observeOutcome(tabId, condition, before, timeout, stable, opens) {
  const start = Date.now(), deadline = start + timeout;
  const remaining = () => Math.max(0, deadline - Date.now());
  const dialog = createDialogOpenWaiter(tabId, timeout);
  const signals = [dialog.promise.then(open => open ? "dialog" : "timeout")];
  if (opens) signals.push(opens.signal);
  let watcher, change, last, since, previous, timer;
  const pause = ms => new Promise(resolve => { timer = setTimeout(() => resolve("sample"), ms); });
  try {
    for (;;) {
      if (activeDialogsByTabId.has(tabId)) return {reason:"javascript-dialog", settled:false};
      try {
        watcher ??= await watchDocument(tabId, timeout);
        last = await inspectTab(tabId, condition ? {...condition, mode:"condition"} : {mode:"change-state"});
      } catch (error) {
        if (!/context|navigat|frame/i.test(error.message) && error.code !== "PAGE_NOT_READY") throw error;
        last = null;
      }
      const now = Date.now();
      const match = last && (condition ? last.matched : last.ready && last.signature !== before.signature);
      if (!match || last?.signature !== previous) since = null;
      previous = last?.signature;
      if (match) since ??= now;
      const settled = !!match && now - since >= stable;
      if ((settled && (condition || !opens)) || now >= deadline) {
        const elapsed_ms = now - start;
        if (condition) return {matched:settled,elapsed_ms,condition,last,...(!settled ? {reason:"timeout"} : {})};
        const changed = !!last && last.signature !== before.signature;
        return {mode:"page-change",changed,settled,elapsed_ms,dialogs:last?.dialogs,
          reason:!changed ? "timeout" : before.url !== last.url ? "navigation" : "page-changed"};
      }
      // One outstanding change notification, reused if the stability timer wins.
      change ??= watcher?.next();
      const events = [...signals];
      if (change) events.push(change);
      if (!last) events.push(pause(75));
      else if (match && !settled) events.push(pause(Math.max(1,stable-(now-since))));
      const event = await Promise.race(events);
      clearTimeout(timer);
      if (event === "open") return null;
      if (event === "dialog") return {reason:"javascript-dialog",settled:false};
      if (event === "closed") { signals.pop(); opens = null; }
      if (event === "navigating") {
        await watcher.stop();
        watcher = change = null;
        since = null;
      } else if (event === "mutation") {
        change = null;
        // Coalesce bursts of DOM writes before inspecting the new layout.
        await new Promise(resolve => setTimeout(resolve, Math.min(75, remaining())));
      }
    }
  } finally {
    clearTimeout(timer);
    dialog.cancel();
    const cleanup = watcher?.stop();
    if (!activeDialogsByTabId.has(tabId)) await cleanup;
  }
}

function waitForCondition(tabId, message) {
  validateWait(message.condition);
  const timeout = Math.min(30000, Math.max(0, Number(message.timeout_ms ?? 5000)));
  const stable = Math.min(timeout, Math.max(0, Number(message.stable_ms ?? 200)));
  return observeOutcome(tabId, message.condition, null, timeout, stable, null);
}


const pendingInputs = new Set();
const guardedInput = new Set(["browser.click","browser.press","browser.type","browser.select","browser.set_checked"]);
const automaticWait = new Set(["browser.click","browser.press","browser.navigate","browser.select","browser.set_checked"]);

async function routeBrowserAction(message) {
  const {action, tab_id:tabId, wait_condition:condition} = message;
  const input = guardedInput.has(action);
  if ((input || action === "browser.close_tab") && (!Number.isInteger(tabId) || tabId <= 0)) {
    throw new BrowserActionError("An explicit tab ID is required", "INVALID_PARAMS");
  }
  if (condition) validateWait(condition);
  const timeout = condition ? Number(message.wait_timeout_ms ?? 5000) :
    automaticWait.has(action) ? Number(message.settle_ms ?? 2000) : 0;
  if (!Number.isFinite(timeout) || timeout < 0 || timeout > 30000) {
    throw new BrowserActionError("Invalid action wait budget", "INVALID_PARAMS");
  }
  if (!input && !timeout && !condition && action !== "browser.navigate") return routeBrowserActionOnce(message);
  if (pendingInputs.has(tabId)) throw new BrowserActionError("Another action is running in this tab", "TAB_BUSY");
  pendingInputs.add(tabId);
  try {
    const tab = await getTab(tabId);
    assertControllableTab(tab);
    if (input) await prepareInputFrame(tab);
    const before = timeout && !condition ? await inspectTab(tab.id, {mode:"change-state"}) : null;
    const guard = input ? await watchBackgroundOpens(tab, message, timeout) : null;
    let result, wait, requests, start;
    try {
      result = await routeBrowserActionOnce(message, tab);
      start = Date.now();
      if (result.click?.dialogOpened || activeDialogsByTabId.has(tab.id)) {
        return {...result,wait:{reason:"javascript-dialog",settled:false}};
      }
      if (timeout || condition) {
        wait = await observeOutcome(tab.id, condition, before, timeout, Math.min(timeout,condition ? 200 : 300), guard)
          .catch(error => ({reason:"observation-failed", matched:false, settled:false,
                            error:{code:error.code || "OBSERVATION_FAILED", message:error.message}}));
      } else if (guard && automaticWait.has(action)) {
        // settle_ms=0 skips DOM monitoring, not protection against async popups.
        const dialog = createDialogOpenWaiter(tab.id, 2000);
        try { await Promise.race([guard.signal, dialog.promise]); }
        finally { dialog.cancel(); }
      }
    } finally {
      if (guard) {
        if (activeDialogsByTabId.has(tab.id)) void guard.finish();
        else requests = await guard.finish();
      }
    }
    if (action === "browser.navigate") {
      // tabs.update can return the previous document before the navigation
      // commits. Read the final tab once, including redirects; never replay it.
      const current = await chrome.tabs.get(tab.id).catch(() => null);
      if (!current) return {id:tab.id, status:"unknown", ready:false, wait};
      return {...current, url:current.pendingUrl || current.url,
        ready:current.status === "complete" && !current.pendingUrl, wait};
    }
    if (!requests?.length) return wait ? {...result,wait} : result;
    const remaining = () => Math.max(0, timeout - (Date.now() - start));
    const opened = await openCapturedTabs(tab, requests, remaining());
    const children = opened.newTabs;
    const reason = children.length ? "new-tab" : "open-blocked";
    wait = {mode:"page-change", reason, changed:!!children.length,
      settled:!!children.length && children.every(child => child.ready), elapsed_ms:Date.now()-start};
    if (condition) {
      wait.matched = false;
      if (children.length !== 1 || opened.blockedOpens || children[0].status === "closed") {
        wait.conditionReason = children.length ? "new-tab-unresolved" : reason;
      } else if (condition.selector?.startsWith("@")) {
        wait.conditionReason = "cross-tab-reference";
      } else {
        const confirmation = await waitForCondition(children[0].id, {condition, timeout_ms:remaining()})
          .catch(error => ({matched:false,error:{code:error.code || "OBSERVATION_FAILED",message:error.message}}));
        wait = {...wait,...confirmation, reason, conditionReason:confirmation.reason, elapsed_ms:Date.now()-start};
      }
    }
    return {...result,...opened,wait};
  } finally {
    pendingInputs.delete(tabId);
  }
}

async function routeBrowserActionOnce(message, targetTab) {
  const action = message.action;
  if (action === "browser.list_tabs") return listTabs();
  if (action === "browser.open_tab") {
    const url = String(message.url || "");
    if (!isControllableUrl(url)) throw new Error("open_tab requires about:blank or an http, https, or file URL");
    if (message.group !== false) requireBrowserSessionId(message);
    const opened = await createTabInNormalWindow(url, message.active === true);
    const taskCreated = await markTaskTab(opened.tab.id).then(() => true, () => false);
    const created = await waitForTabComplete(opened.tab.id, Math.min(Math.max(Number(message.timeout_ms) || 15000, 1), 60000)) ||
      await chrome.tabs.get(opened.tab.id);
    // Failure to decorate an already-created tab must not invite a second open.
    let group, groupError;
    if (message.group !== false) {
      try { group = await groupTabForSession(created, message); }
      catch (error) { groupError = {code:error.code || "GROUP_FAILED", message:error.message}; }
    }
    return {
      ...(groupError ? {groupError} : {}),
      taskCreated, id: created.id, title: created.title || "", url: created.url || url, status: created.status || "loading",
      windowId: created.windowId, windowType: "normal", createdWindow: opened.createdWindow,
      ready: created.status === "complete" && isControllableUrl(created.url),
      ...(group && !group.unsupported ? {tabGroup: group.title, groupId: group.groupId} : {}),
      ...(group?.unsupported ? {groupingUnsupported: true} : {})
    };
  }

  const tab = targetTab || await getTab(message.tab_id);
  assertControllableTab(tab);
  switch (action) {
    case "browser.observe": return inspectTab(tab.id, {region:message.region, offset:message.offset, limit:message.limit, include_hidden:message.include_hidden, feedback:message.feedback});

    case "browser.wait": return waitForCondition(tab.id, message);

    case "browser.get_state": return getState(tab);

    case "browser.screenshot": return captureScreenshot(tab.id, message.format || "jpeg");

    case "browser.click":

    case "browser.type": {
      const timings = {};
      await timedStep(timings,'page_domain_ms',() => ensureCdpDomain(tab.id, "Page"));
      await timedStep(timings,'viewport_ready_ms',() => ensureInteractiveViewport(tab));
      const result = await (action === 'browser.click' ? click(tab,message) : typeText(tab,message));
      return {...result,timings:{...timings,...result.timings}};
    }

    case "browser.press": await ensureCdpDomain(tab.id, "Page"); await ensureInteractiveViewport(tab); return press(tab, message);

    case "browser.select": await ensureCdpDomain(tab.id, "Page"); return selectOption(tab, message);

    case "browser.set_checked": await ensureCdpDomain(tab.id, "Page"); return setChecked(tab, message);

    case "browser.read": return readElement(tab, message);

    case "browser.navigate": {
      const url = String(message.url || "");
      if (!isControllableUrl(url)) throw new Error("navigate requires about:blank or an http, https, or file URL");
      return chrome.tabs.update(tab.id, {url});
    }

    case "browser.close_tab":
      if (message.allow_user_tab !== true && !await isTaskTab(tab.id)) {
        throw new BrowserActionError("Not a task-created tab; explicit permission required", "USER_TAB_PROTECTED");
      }
      await chrome.tabs.remove(tab.id);
      attachedTabIds.delete(tab.id);
      return {closed: true, tabId: tab.id};

    case "browser.go_back":
      await chrome.tabs.goBack(tab.id);
      return {tabId: tab.id, direction: "back"};

    default: throw new Error(`Unknown browser action: ${action}`);
  }
}

function createDialogOpenWaiter(tabId, timeoutMs = 1000) {
  let finished = false;
  let timer;
  let resolvePromise;
  const waiters = dialogOpenWaitersByTabId.get(tabId) || new Set();
  const finish = (opened) => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    waiters.delete(finish);
    if (waiters.size === 0) dialogOpenWaitersByTabId.delete(tabId);
    resolvePromise(opened);
  };
  const promise = new Promise((resolve) => {
    resolvePromise = resolve;
    if (activeDialogsByTabId.has(tabId)) finish(true);
    else {
      waiters.add(finish);
      dialogOpenWaitersByTabId.set(tabId, waiters);
      timer = setTimeout(() => finish(false), timeoutMs);
    }
  });
  return {promise, cancel: () => finish(false)};
}

chrome.debugger.onEvent.addListener((source, method, params) => {
  const {tabId} = source;
  if (!Number.isInteger(tabId)) return;
  if (method === "Target.attachedToTarget" && params?.targetInfo?.type === "iframe") {
    void initializeChildFrameSession(tabId, params.sessionId);
  }
  if (method === "Target.detachedFromTarget") {
    childSessionsByTabId.get(tabId)?.delete(params.sessionId);
    enabledCdpDomainsByTarget.delete(cdpTargetKey(tabId, params.sessionId));
    isolatedWorldsByTarget.delete(cdpTargetKey(tabId, params.sessionId));
    const contexts = frameContextsByTabId.get(tabId);
    for (const [frameId, context] of contexts || []) {
      if (context.sessionId === params.sessionId) contexts.delete(frameId);
    }
  }
  if (method === "Runtime.executionContextCreated") {
    const context = params?.context;
    const frameId = context?.auxData?.frameId;
    if (frameId && context?.auxData?.isDefault !== false) {
      const contexts = frameContextsByTabId.get(tabId) || new Map();
      contexts.set(frameId, {sessionId: source.sessionId || null, contextId: context.id});
      frameContextsByTabId.set(tabId, contexts);
    }
  }
  if (method === "Runtime.executionContextDestroyed") {
    const contexts = frameContextsByTabId.get(tabId);
    for (const [frameId, context] of contexts || []) {
      if (context.contextId === params.executionContextId && context.sessionId === (source.sessionId || null)) contexts.delete(frameId);
    }
    const targetKey = cdpTargetKey(tabId, source.sessionId || null);
    const worlds = isolatedWorldsByTarget.get(targetKey);
    for (const [frameId, contextId] of worlds || []) if (contextId === params.executionContextId) worlds.delete(frameId);
    if (worlds?.size === 0) isolatedWorldsByTarget.delete(targetKey);
  }
  handleInternalScreencastEvent(tabId, method, params);

  if (method === "Page.javascriptDialogOpening") {
    activeDialogsByTabId.set(tabId, {
      type: String(params?.type || "alert"),
      message: String(params?.message || ""),
      ...(params?.type === "prompt" ? {defaultValue: String(params?.defaultPrompt || "")} : {})
    });
    for (const waiter of dialogOpenWaitersByTabId.get(tabId) || []) waiter(true);
  }
  if (method === "Page.javascriptDialogClosed") activeDialogsByTabId.delete(tabId);

  if (method === "Page.frameNavigated" || method === "Page.frameStartedLoading" || method === "Runtime.executionContextDestroyed") {
    invalidateTabSnapshots(tabId, method);
  }
});
chrome.debugger.onDetach.addListener(({tabId}) => {
  pendingScreencastFrames.get(tabId)?.finish(null);
  attachedTabIds.delete(tabId);
  debuggerAttachPromisesByTabId.delete(tabId);
  clearDebuggerDetachTimer(tabId);
  activeCdpRequestsByTabId.delete(tabId);
  for (const key of enabledCdpDomainsByTarget.keys()) if (key.startsWith(`${tabId}:`)) enabledCdpDomainsByTarget.delete(key);
  for (const key of isolatedWorldsByTarget.keys()) if (key.startsWith(`${tabId}:`)) isolatedWorldsByTarget.delete(key);
  activeDialogsByTabId.delete(tabId);
  dialogOpenWaitersByTabId.delete(tabId);
  invalidateTabSnapshots(tabId, "debugger-detach");
  frameContextsByTabId.delete(tabId);
  childSessionsByTabId.delete(tabId);

});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url || changeInfo.status === "loading") {
    renderedInputTabs.delete(tabId);
    invalidateTabSnapshots(tabId, "tab-update");
    for (const key of isolatedWorldsByTarget.keys()) if (key.startsWith(`${tabId}:`)) isolatedWorldsByTarget.delete(key);
  }
  if (changeInfo.status === "complete") {
    void restoreAutomationCursorState(tabId).catch(() => undefined);
  }
});
chrome.tabs.onRemoved.addListener((tabId) => {
  renderedInputTabs.delete(tabId);
  void chrome.storage.session.remove(taskTabKey(tabId));
  pendingScreencastFrames.get(tabId)?.finish(null);
  screencastQueuesByTabId.delete(tabId);
  automationCursorStatesByTabId.delete(tabId);
  clearDebuggerDetachTimer(tabId);
  activeCdpRequestsByTabId.delete(tabId);
  for (const key of enabledCdpDomainsByTarget.keys()) if (key.startsWith(`${tabId}:`)) enabledCdpDomainsByTarget.delete(key);
  for (const key of isolatedWorldsByTarget.keys()) if (key.startsWith(`${tabId}:`)) isolatedWorldsByTarget.delete(key);
  void chrome.storage.session.remove(`${AUTOMATION_CURSOR_STORAGE_PREFIX}${tabId}`);
  activeDialogsByTabId.delete(tabId);
  dialogOpenWaitersByTabId.delete(tabId);
  attachedTabIds.delete(tabId);
  debuggerAttachPromisesByTabId.delete(tabId);
  invalidateTabSnapshots(tabId, "tab-removed");
  tabSnapshotStates.delete(tabId);
  frameContextsByTabId.delete(tabId);
  childSessionsByTabId.delete(tabId);
});

const browserMethods = new Set(["browser.list_tabs","browser.open_tab","browser.close_tab","browser.observe","browser.read","browser.click","browser.type","browser.press","browser.wait","browser.screenshot","browser.get_state","browser.navigate","browser.select","browser.set_checked","browser.go_back"]);
