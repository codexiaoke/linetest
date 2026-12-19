declare module '*.jpg?inline' {
  const dataUrl: string;
  export default dataUrl;
}
declare module '*.tpl.js?raw' {
  const source: string;
  export default source;
}
