// 工具桥尚未接入会话，提前退出以免调用方将空进程误判为已就绪的服务。
process.stderr.write('Linetest 作品工具桥尚未接通\n');
process.exitCode = 1;
