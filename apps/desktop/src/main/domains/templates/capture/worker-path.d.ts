// 仅声明 electron-vite 的模块路径导入，避免把构建器的只读环境变量扩展带进宿主。
declare module '*?modulePath' {
  const path: string;
  export default path;
}
