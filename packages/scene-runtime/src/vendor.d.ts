// RoughJS 的独立 CJS 入口没有声明；生成器类型仍沿用上游公开声明。
declare module 'roughjs/bundled/rough.cjs.js' {
  const rough: { generator(): import('roughjs/bin/generator.js').RoughGenerator };
  export default rough;
}
