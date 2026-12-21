import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { RequestPermissionRequest } from '@agentclientprotocol/sdk';
import { agentCacheKey } from '@linetest/contracts';
import {
  cachedMode,
  cachedModel,
  commandOptions,
  mcpApproval,
  mcpOptions,
  modeFixture,
  outlineCall,
  outlineInput,
} from './acp-test-harness.js';

it('Codex 新建和恢复会话先设只读，再恢复模型，旧缓存和配置通知都不暴露模式', async () => {
  const f = modeFixture();
  f.store.write({ ...f.store.read(), configs: { [f.key]: [cachedMode, cachedModel] } });
  const first = f.start(true);
  expect(f.store.read().configs[f.key]).toEqual([cachedModel]);
  await first.dispatch(f.create);
  expect(first.getSnapshot().session.configOptions).toEqual([cachedModel]);
  await vi.waitFor(() => expect(first.getSnapshot().session.connection.status).toBe('ready'), {
    timeout: 10000,
  });
  expect(f.calls()).toEqual(['new', 'mode=read-only', 'model=b']);
  expect(first.getSnapshot().agentConfigs[f.key]).toEqual([cachedModel]);
  expect(f.store.read().configs[f.key]).toEqual([cachedModel]);
  await first.close();

  const next = f.start();
  await next.dispatch({ type: 'open_work', directory: f.create.directory });
  await next.dispatch({ type: 'send_prompt', text: '继续' });
  expect(f.calls().slice(3)).toEqual(['load', 'mode=read-only', 'model=b', 'prompt:read-only']);
  await expect(
    next.dispatch({ type: 'set_session_config', id: 'mode', value: 'agent' }),
  ).rejects.toThrow();
  await next.dispatch({ type: 'set_session_config', id: 'model', value: 'a' });
  expect(f.calls().slice(6)).toEqual(['prompt:read-only', 'model=a']);
  expect(next.getSnapshot().session.configOptions).toEqual([{ ...cachedModel, value: 'a' }]);
  expect(f.store.read().configs[f.key]).toEqual([{ ...cachedModel, value: 'a' }]);
});

it('自定义 codex-acp 已只读时不重复设置，回合中自行切换后恢复只读', async () => {
  const f = modeFixture('local', 'codex-acp.mjs', '--readonly', '--slow');
  const host = f.start();
  await host.dispatch(f.create);
  await host.dispatch({ type: 'send_prompt', text: '切模式' });
  await host.dispatch({ type: 'send_prompt', text: '继续' });
  expect(f.calls()).toEqual(['new', 'prompt:read-only', 'mode=read-only', 'prompt:read-only']);
  expect(host.getSnapshot().session.configOptions.map((o) => o.id)).toEqual(['model']);
});

it('重开已有对话时按完整通道键续接，同 ID 不同启动参数必须新建会话', async () => {
  const f = modeFixture('codex', '合成适配器.mjs', '--profile', '配置一');
  const first = f.start();
  await first.dispatch(f.create);
  await first.dispatch({ type: 'create_conversation' });
  await first.dispatch({ type: 'send_prompt', text: '开始' });
  await first.close();

  const open = { type: 'open_work', directory: f.create.directory };
  const second = f.start();
  await second.dispatch(open);
  await second.dispatch({ type: 'send_prompt', text: '继续' });
  expect(f.calls().slice(3)).toEqual(['load', 'mode=read-only', 'prompt:read-only']);
  await second.close();

  f.config.write({
    ...f.config.read(),
    preferredAgent: { ...f.agent, args: ['--test-mode', '--profile', '配置二'] },
  });
  const third = f.start();
  await third.dispatch(open);
  await third.dispatch({ type: 'send_prompt', text: '另一通道' });
  expect(f.calls().slice(6)).toEqual(['new', 'mode=read-only', 'prompt:read-only']);
});

it('Codex 未声明模式时不发送设置请求', async () => {
  const f = modeFixture('codex', 'agent.mjs', '--no-mode');
  const host = f.start();
  await host.dispatch(f.create);
  await host.dispatch({ type: 'send_prompt', text: '继续' });
  expect(f.calls()).toEqual(['new', 'prompt:agent']);
  expect(host.getSnapshot().session.messages.some((m) => m.role === 'system')).toBe(false);
});

it('Codex 设置只读失败时仅记录固定提示，保留可用连接', async () => {
  const f = modeFixture('codex', 'agent.mjs', '--refuse');
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const host = f.start();
  await host.dispatch(f.create);
  await host.dispatch({ type: 'send_prompt', text: '继续' });
  expect(host.getSnapshot().session.connection.status).toBe('ready');
  expect(f.calls()).toEqual(['new', 'mode=read-only', 'prompt:agent']);
  const warning = '没能把 Codex 切到只读模式，它可能会直接运行本机命令。';
  expect(warn).toHaveBeenCalledWith(warning);
  expect(host.getSnapshot().session.messages[0]).toMatchObject({
    role: 'system',
    items: [{ kind: 'text', text: warning }],
  });
  expect(JSON.stringify([warn.mock.calls, host.getSnapshot().session])).not.toContain(
    'synthetic-secret',
  );
});

it('旧版缓存和后台探测滤除 Codex 模式，跨通道切换也不能写入模式，其他通道保持原行为', async () => {
  const f = modeFixture('other');
  const codex = { id: 'local', command: join(f.config.configDir, 'codex-acp.mjs'), args: [] };
  const key = agentCacheKey(codex);
  f.config.write({ ...f.config.read(), agentConfigCache: { [key]: [cachedMode] } });
  const host = f.start();
  expect(host.getSnapshot().agentConfigs[key]).toEqual([]);
  await host.dispatch(f.create);
  await host.dispatch({ type: 'refresh_agent_catalog', agent: codex });
  expect(host.getSnapshot().agentConfigs[key]).toEqual([cachedModel]);
  expect(f.store.read().configs[key]).toEqual([cachedModel]);
  await expect(
    host.dispatch({
      type: 'set_session_config',
      agent: codex,
      id: 'mode',
      value: 'agent-full-access',
    }),
  ).rejects.toThrow();
  expect(host.getSnapshot().preferredAgent).toEqual(f.agent);
  await host.dispatch({ type: 'set_agent_permission_mode', mode: 'auto' });
  await host.dispatch({ type: 'send_prompt', text: '执行 touch linetest.json' });
  await host.dispatch({ type: 'set_session_config', id: 'mode', value: 'agent-full-access' });
  expect(f.calls()).toEqual(['new', 'prompt:agent', 'reply:allow', 'mode=agent-full-access']);
  expect(f.store.read().configs[f.key]?.[0]?.id).toBe('mode');
});

// batch-1221-r2 的 github[15] 和 search[23] 原文，仅作为权限载荷，绝不执行。
const browserCommands = [
  'ego-browser nodejs -e \'const task=await useTaskSpace("GitHub search tutorial refs");const page=task.page("p1"),dir="/Users/xiaoke/video/linetest-works/accept-github-search/assets/参考图/";const size=async()=>await page.cdp("Emulation.setDeviceMetricsOverride",{width:1280,height:720,deviceScaleFactor:1,mobile:false});await size();const shot=async(name,clip)=>{if(clip){const {data}=await page.cdp("Page.captureScreenshot",{format:"png",clip:{x:0,y:0,width:1280,height:720,scale:1,...clip}});await (await import("node:fs/promises")).writeFile(dir+name+".png",Buffer.from(data,"base64"));console.log(name)}else console.log(await page.screenshot({path:dir+name+".png"}))};await shot("03-Best-match",{y:64,width:916,height:390});await page.click(\'\\\'\'loc=role:button[name="Sort by: Best match"]\'\\\'\');console.log((await page.snapshot()).split("\\n").filter(l=>/menuitem|Most stars|Fewest stars|Best match/.test(l)).join("\\n"));console.log(await page.evaluate(()=>[...document.querySelectorAll(\'\\\'\'[role=menu],[role=menuitemradio]\'\\\'\')].map(i=>[i.innerText,i.getBoundingClientRect().toJSON()])))\'',
  'ego-browser nodejs -e \'const task=await useTaskSpace("GitHub 仓库搜索演示");const p=task.page("p1"); const folder="/Users/xiaoke/video/linetest-works/accept-github-search/assets/参考图/";const shot=async(name,x,y,width,height)=>console.log(await p.screenshot({path:folder+name+".png",clip:{x,y,width,height},scale:"css"}));const crop=async()=>await p.evaluate(()=>{for(const h of document.querySelectorAll("h3")){const a=h.querySelector("a");if(!a||!a.textContent.includes("/"))continue; const canvas=document.createElement("canvas");const g=canvas.getContext("2d");g.font=getComputedStyle(a).font;let left=Math.ceil(a.getBoundingClientRect().x-h.getBoundingClientRect().x+g.measureText(a.textContent.split("/")[0]+"/").width);h.style.clipPath="inset(0 0 0 "+left+"px)"}});await crop();await shot("05-stars",0,65,1104,621);console.log(await p.evaluate(()=>[...document.querySelectorAll(\'\\\'\'a[aria-label$=" stars"]\'\\\'\')].slice(0,3).map(e=>[e.getAttribute("aria-label"),e.getBoundingClientRect().toJSON()])))\'',
];
const once = { card: false, reply: 'reply:allow_once' };
it.each(['approval_required', 'auto_accept_edits', 'auto', 'full_access'])(
  '%s 档下浏览器命令、普通命令及各类工具只允许一次，不弹卡',
  async (mode) => {
    const f = modeFixture();
    const host = f.start();
    await host.dispatch(f.create);
    await host.dispatch({ type: 'set_agent_permission_mode', mode });
    for (const command of [...browserCommands, 'touch linetest.json .pi .linetest']) {
      expect(
        await mcpApproval(host, f.calls, {
          updates: [],
          rawInput: { command, cwd: f.create.directory },
          options: commandOptions,
        }),
      ).toEqual(once);
    }
    expect(await mcpApproval(host, f.calls)).toEqual(once);
    for (const rawInput of [
      { ...outlineInput, server: 'other' },
      { ...outlineInput, tool: 'generate_image' },
      {},
    ])
      expect(await mcpApproval(host, f.calls, { rawInput })).toEqual(once);
  },
);

it.each(['codex', 'other'])(
  '%s 只按单次类型授权，选项缺失、误标或仅能记住时不弹卡也不授权',
  async (id) => {
    const f = modeFixture(id);
    const host = f.start();
    await host.dispatch(f.create);
    const approve = (options: RequestPermissionRequest['options']) =>
      mcpApproval(host, f.calls, { options });
    expect(await approve(commandOptions)).toEqual(once);
    const persistent = mcpOptions.slice(1);
    const denied = { card: false, reply: 'reply:cancel' };
    expect(await approve(persistent)).toEqual(denied);
    expect(
      await approve(
        persistent.map((o) => (o.kind === 'allow_always' ? { ...o, kind: 'allow_once' } : o)),
      ),
    ).toEqual(denied);
    expect(
      await approve([{ kind: 'allow_always', optionId: 'allow_once', name: 'Allow' }]),
    ).toEqual({ card: false, reply: 'reply:cancelled' });
    expect(
      await approve([...persistent, { kind: 'allow_once', optionId: 'single', name: '允许一次' }]),
    ).toEqual({ card: false, reply: 'reply:single' });
  },
);

it('优先 decline，合并同轮 diff 的移动目标，不向下一轮复用调用 ID', async () => {
  const f = modeFixture();
  const host = f.start();
  await host.dispatch(f.create);
  const updates = [
    {
      ...outlineCall,
      kind: 'edit' as const,
      content: [{ type: 'diff' as const, path: 'linetest.json', newText: '内容' }],
    },
  ];
  expect(
    await mcpApproval(host, f.calls, {
      updates,
      kind: null,
      options: [...commandOptions].reverse(),
    }),
  ).toEqual({ card: false, reply: 'reply:decline' });
  expect(f.calls().filter((c) => c.startsWith('prompt:'))).toHaveLength(1);
  expect(await mcpApproval(host, f.calls, { updates: [], kind: null })).toEqual(once);
});

it('文件拒绝中断后同一轮只补发一次系统说明，下一轮可再次恢复', async () => {
  const f = modeFixture();
  const host = f.start();
  await host.dispatch(f.create);
  for (const text of ['拦截甲', '拦截乙']) await host.dispatch({ type: 'send_prompt', text });
  const calls = f.calls();
  expect(calls.filter((c) => c === 'blocked:cancel')).toHaveLength(4);
  const notices = calls.filter((c) => c.startsWith('【Linetest 系统说明】'));
  expect(notices).toHaveLength(2);
  expect(notices[0]).toMatch(/linetest\.json.*edit_timeline/);
  const { messages } = host.getSnapshot().session;
  expect(messages.filter((m) => m.role === 'user')).toHaveLength(2);
  expect(messages.filter((m) => m.role === 'system')).toHaveLength(2);
  expect(
    messages.some(
      (m) => m.role === 'system' && m.items.some((i) => i.kind === 'text' && i.text === notices[0]),
    ),
  ).toBe(true);
});
it('用户主动停止后不会因同轮拒绝而继续', async () => {
  const f = modeFixture();
  const host = f.start();
  await host.dispatch(f.create);
  const done = host.dispatch({ type: 'send_prompt', text: '拦截后等待' });
  await vi.waitFor(() => expect(f.calls()).toContain('blocked:cancel'), { timeout: 10000 });
  await host.dispatch({ type: 'cancel_prompt' });
  await done;
  expect(f.calls().filter((c) => c.startsWith('prompt:'))).toHaveLength(1);
});
it('文件代理在作品外创建和覆盖普通文件，读取最新内容且不制卡', async () => {
  const f = modeFixture();
  const host = f.start();
  await host.dispatch(f.create);
  await host.dispatch({ type: 'send_prompt', text: '读写普通文件' });
  expect(f.calls().at(-1)).toBe('read:乙');
  expect(
    host
      .getSnapshot()
      .session.messages.flatMap((m) => m.items)
      .some((i) => i.kind === 'modification'),
  ).toBe(false);
});

it('文件代理拒绝读凭据并显示系统说明，不泄露配置内容', async () => {
  const f = modeFixture();
  f.config.write({
    ...f.config.read(),
    plugins: {
      pexels_stock_media: { enabled: true, settings: { apiKey: 'synthetic-private-key' } },
    },
  });
  const host = f.start();
  await host.dispatch(f.create);
  await host.dispatch({ type: 'send_prompt', text: '读凭据' });
  expect(f.calls().at(-1)).toBe('denied');
  const { session } = host.getSnapshot();
  expect(session.messages.at(-1)).toMatchObject({
    role: 'system',
    items: [{ kind: 'text', text: expect.stringContaining('存着用户的 Key') }],
  });
  expect(JSON.stringify(session)).not.toContain('synthetic-private-key');
});
