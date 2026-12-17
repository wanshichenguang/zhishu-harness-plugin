import { layoutAtlas, type Point } from './atlas.ts'

self.onmessage = (event: MessageEvent<Point[]>) => self.postMessage(layoutAtlas(event.data))
