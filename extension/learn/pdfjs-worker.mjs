// learn/pdfjs-worker.mjs — 扩展页的 pdf.js 模块 Worker 入口：先垫片，再 vendor worker。
// 为什么要这一层（2026-09-11 全回归 A 面）：Safari iOS 17.2+ / Chrome <147 / Firefox 109+ 的扩展页
// Worker 缺现代标准库方法（withResolvers / Iterator / Map.getOrInsertComputed / Uint8Array.toHex 等），
// 抛在 Worker 里主线程看不见。扩展页 CSP 是 script-src 'self'，blob: Worker 不可用，所以垫片只能
// 以「扩展自己的文件」进 Worker。静态 import 保证顺序；vendor 文件一个字节不改。
import './pdfjs-polyfill.mjs';
import '../vendor/pdfjs/build/pdf.worker.mjs';
