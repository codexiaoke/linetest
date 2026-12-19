import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { app, BrowserWindow, ipcMain } from 'electron';
import { frameToTickRange } from '@linetest/core';
import {
  applyFixture,
  callDirector,
  currentWork,
  voiceClip,
  withMediaWork,
} from '../fixtures/media-fixtures.js';

import { EventEmitter, once } from 'node:events';
import { pcm16ToWav } from '../../domains/speech/tts/speech-gateway.js';
const audio = join(process.cwd(), 'fake.wav');
const pcm = Buffer.alloc(48000 * 2);
for (let i = 0; i < pcm.length; i += 2) pcm.writeInt16LE(Math.round(12000 * Math.sin(i * 0.04)), i);
writeFileSync(audio, pcm16ToWav(pcm, 48000));
// 测试进程的音频服务需读取临时合成 WAV，工作台渲染进程仍启用沙箱。
app.commandLine.appendSwitch('disable-features', 'AudioServiceSandbox');
app.commandLine.appendSwitch('use-fake-device-for-media-stream');
app.commandLine.appendSwitch('use-file-for-fake-audio-capture', audio);
app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
app.setPath('userData', process.cwd());

async function run() {
  let uploads = 0;
  const authorization: (string | null)[] = [];
  await withMediaWork(
    async (host, _directory, root) => {
      const command = process.env.LINETEST_VOICE_NODE;
      assert(command);
      const service = join(root, 'fixture.mjs');
      const received = join(root, 'prompt.json');
      const mode = join(root, 'mode.txt');
      writeFileSync(mode, 'ok');
      // 两个独立的 stdio 子进程分别模拟语音识别和导演。识别前实际读取 WAV，拒绝空白录音。
      writeFileSync(
        service,
        `
import {createInterface} from 'node:readline';
import {writeFileSync,readFileSync} from 'node:fs';
for await (const line of createInterface({input:process.stdin})){
  const {id,method,params}=JSON.parse(line);
  if(id===undefined)continue;
  let result={};
  if(method==='initialize') result={protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'},agentCapabilities:{promptCapabilities:{image:true}}};
  if(method==='session/new') result={sessionId:'voice'};
  if(method==='session/prompt'){
    writeFileSync(${JSON.stringify(received)},JSON.stringify(params.prompt));
    result={stopReason:'end_turn'};
  }
  if(method==='tools/call'){
    const wav=readFileSync(params.arguments.audio_path);
    if(wav.readUInt32LE(24)!==16000||!wav.subarray(44).some(n=>n)) throw Error('没有取得麦克风采样');
    if(readFileSync(${JSON.stringify(mode)},'utf8')==='error')
      result={isError:true,content:[{type:'text',text:params.arguments.audio_path+' 私人指令 secret-not-registered'}]};
    else result={structuredContent:{protocol:'linetest-asr/1',segments:[{start:0,end:0.1,text:'这里慢一点'}]}};
  }
  console.log(JSON.stringify({id,jsonrpc:'2.0',result}));
}`,
      );
      await host.dispatch({
        type: 'set_preferred_agent',
        preferredAgent: { id: 'synthetic', command, args: [service] },
      });
      await host.dispatch({
        type: 'save_speech_recognition',
        config: { driver: 'mcp', command, args: JSON.stringify(service) },
      });
      applyFixture(host, {
        type: 'add_clip',
        trackId: 'cue',
        clip: voiceClip('intro', '晨光穿过了树林', 0),
      });
      const win = new BrowserWindow({
        show: false,
        width: 1360,
        height: 900,
        webPreferences: {
          preload: join(process.cwd(), 'preload/index.cjs'),
          backgroundThrottling: false,
          contextIsolation: true,
          sandbox: true,
        },
      });
      ipcMain.handle('workbench:snapshot', () => host.getSnapshot());
      ipcMain.handle('workbench:dispatch', (_, request: unknown) => host.dispatch(request));
      const replies = new EventEmitter();
      let delayReply = false;
      ipcMain.handle('workbench:recognize-voice', async (_, request: unknown) => {
        const text = await host.recognizeVoice(request);
        if (delayReply) {
          replies.emit('recognized');
          await once(replies, 'release');
        }
        return text;
      });
      const unsubscribe = host.subscribe((snapshot) =>
        win.webContents.send('workbench:changed', snapshot),
      );
      const dom = (code: string) => win.webContents.executeJavaScript(code);
      const byLabel = (label: string) => `document.querySelector('[aria-label="${label}"]')`;
      const input = `document.querySelector('[role="textbox"][aria-label="智能体指令"]')`;
      const wait = async (condition: string) => {
        for (let i = 0; i < 200; i++) {
          if (await dom('Boolean(' + condition + ')')) return;
          await delay(25);
        }
        throw new Error(condition + ' 超时 ' + (await dom('document.body.innerText')));
      };
      const click = async (label: string) => {
        await wait(byLabel(label) + '?.disabled===false');
        await dom(byLabel(label) + '.click()');
      };
      const point = async (label: string) =>
        dom(
          `(()=>{const r=${byLabel(label)}.getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()`,
        );
      const capture = async (name: string) => {
        const path = process.env.LINETEST_VOICE_SCREENSHOTS;
        if (!path) return;
        await delay(160);
        writeFileSync(join(path, name + '.png'), (await win.webContents.capturePage()).toPNG());
      };
      const edit = (text: string) =>
        dom(`(()=>{
      const field=${input};
      field.textContent=${JSON.stringify(text)};
      field.dispatchEvent(new Event('input',{bubbles:true}));
    })()`);
      const hold = async () => {
        const pos = await point('按住说话');
        win.webContents.sendInputEvent({
          type: 'mouseDown',
          button: 'left',
          clickCount: 1,
          ...pos,
        });
        await wait(byLabel('麦克风电平') + '?.getAttribute("aria-valuenow") > 0');
        return () =>
          win.webContents.sendInputEvent({
            type: 'mouseUp',
            button: 'left',
            clickCount: 1,
            ...pos,
          });
      };
      const frame = async () => {
        const title = await dom(
          `document.querySelector('[aria-label="预览走带条"] [title^="第 "]')?.title`,
        );
        const match = /^第 (\d+) 帧/.exec(title);
        assert(match, '预览走带条缺少当前帧号');
        return Number(match[1]);
      };
      try {
        await win.loadFile(join(process.cwd(), 'renderer/renderer/index.html'));
        await click('播放');
        await wait(byLabel('暂停'));
        // 冷启动时首帧准备存在延迟，等实际走带后再触发按住说话。
        await wait(
          `/^第 [1-9]/.test(document.querySelector('[aria-label="预览走带条"] div[title]')?.title)`,
        );
        const release = await hold();
        const paused = await frame();
        assert(paused > 0);
        await wait(byLabel('播放'));
        await capture('dark-recording');
        await delay(340);
        assert.equal(await frame(), paused);
        release();
        await wait(input + '?.textContent==="这里慢一点"');
        await wait(byLabel('取消添加批注'));
        assert.equal(currentWork(host).annotations.length, 0);
        assert(!host.getSnapshot().session.messages.some((m) => m.role === 'user'));
        await capture('dark-draft');
        await host.dispatch({ type: 'set_ui_theme', uiTheme: 'light' });
        await wait('document.querySelector(\'[data-theme="light"]\')');
        await capture('light-draft');
        await edit('这里再慢一点');
        await click('发送');
        await wait('document.body.innerText.includes("批注：这里再慢一点")');
        await wait('!' + byLabel('停止生成'));
        const [note] = currentWork(host).annotations;
        assert(note);
        assert.equal(note.status, 'open');
        assert.equal(note.atTick, frameToTickRange(paused, currentWork(host).fps).startTick);
        assert.equal(note.text, '这里再慢一点');
        assert(readFileSync(received, 'utf8').includes('annotationId: ' + note.id));
        assert.equal(currentWork(host).assets.length, 0);
        await capture('light-sent');
        // 框选会先暂停。焦点在空输入框时，空格只录音，不触发播放。
        await click('框选提问');
        await wait(byLabel('拖动画面框选提问'));
        const box = await point('拖动画面框选提问');
        for (const type of ['mouseDown', 'mouseMove', 'mouseUp'] as const) {
          const delta = type === 'mouseDown' ? 0 : 65;
          win.webContents.sendInputEvent({
            type,
            button: 'left',
            clickCount: 1,
            x: box.x + delta,
            y: box.y + delta,
          });
          await delay(50);
        }
        await wait(byLabel('移除画布上下文'));
        await delay(250);
        await dom(input + '.focus()');
        const space = (type: string) =>
          dom(
            input +
              `.dispatchEvent(new KeyboardEvent('${type}',{key:' ',bubbles:true,cancelable:true}))`,
          );
        assert.equal(await space('keydown'), false);
        await wait(byLabel('麦克风电平') + '?.getAttribute("aria-valuenow") > 0');
        await capture('light-recording');
        await space('keyup');
        await wait(input + '?.textContent==="这里慢一点"');
        await wait('document.body.innerText.includes("发送时添加选区批注")');
        assert.equal(await frame(), paused);
        assert.equal(await space('keydown'), true);
        await click('发送');
        await wait('document.querySelectorAll(\'[aria-label="用户引用"]\').length===2');
        await wait('!' + byLabel('停止生成'));
        assert(currentWork(host).annotations[1]?.region);
        // 时间尺拖选优先于播放头。清空草稿或仅取消批注均不写待办。
        const ruler = await point('时间标尺');
        for (const type of ['mouseDown', 'mouseMove', 'mouseUp'] as const) {
          const x = ruler.x - (type === 'mouseDown' ? 315 : 245);
          win.webContents.sendInputEvent({
            type,
            button: 'left',
            clickCount: 1,
            modifiers: type === 'mouseMove' ? ['leftbuttondown'] : [],
            x,
            y: ruler.y,
          });
          await delay(50);
        }
        await wait(`document.querySelector('[aria-label="待发送引用"] [data-selected]')`);
        (await hold())();
        await wait(byLabel('取消添加批注'));
        await edit('');
        await wait('!' + byLabel('取消添加批注'));
        assert.equal(currentWork(host).annotations.length, 2);
        (await hold())();
        await wait(byLabel('取消添加批注'));
        await click('填入输入框编辑重发');
        await wait('!' + byLabel('取消添加批注'));
        await edit('');
        (await hold())();
        await wait(byLabel('取消添加批注'));
        await click('取消添加批注');
        await click('发送');
        await wait(`document.querySelectorAll('[aria-label="用户引用"]').length===3`);
        await wait('!' + byLabel('停止生成'));
        assert.equal(currentWork(host).annotations.length, 2);
        (await hold())();
        await wait(byLabel('取消添加批注'));
        await click('发送');
        await wait(`document.querySelectorAll('[aria-label="用户引用"]').length===4`);
        await wait('!' + byLabel('停止生成'));
        const rangeNote = currentWork(host).annotations[2];
        const ref = host
          .getSnapshot()
          .session.messages.findLast((m) => m.role === 'user')
          ?.references?.find((ref) => ref.kind === 'range');
        assert(rangeNote && ref?.kind === 'range');
        assert.equal(rangeNote.atTick, ref.range.startTick);
        assert.equal(rangeNote.durationTicks, ref.range.endTick - ref.range.startTick);
        assert(readFileSync(received, 'utf8').includes('annotationId: ' + rangeNote.id));
        const abort = await hold();
        await dom('window.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape"}))');
        abort();
        await delay(150);
        assert.equal(await dom(input + '.textContent'), '');
        assert.equal(currentWork(host).annotations.length, 3);
        // 先让识别服务返回带路径与凭据的正文，连 Electron 打印的 IPC 错误也只能含安全分类。
        writeFileSync(mode, 'error');
        (await hold())();
        await wait(byLabel('取消语音输入') + ' && document.body.innerText.includes("重试识别")');
        const errorText = await dom('document.body.innerText');
        assert.match(errorText, /语音识别服务返回错误/);
        assert.doesNotMatch(errorText, /私人指令|secret-not-registered|\.wav/);
        await click('取消语音输入');
        writeFileSync(mode, 'ok');
        // 识别已在主进程完成，延迟 IPC 回程，覆盖单靠主进程取消挡不住的迟到结果。
        delayReply = true;
        const recognized = once(replies, 'recognized');
        (await hold())();
        await recognized;
        const previous = host.getSnapshot().session.activeConversationId;
        assert(previous);
        await host.dispatch({ type: 'create_conversation' });
        await wait('!document.body.innerText.includes("这里再慢一点")');
        replies.emit('release');
        delayReply = false;
        await delay(200);
        assert.equal(await dom(input + '.textContent'), '');
        assert.equal(await dom('Boolean(' + byLabel('取消添加批注') + ')'), false);
        await host.dispatch({ type: 'select_conversation', conversationId: previous });
        await wait('document.body.innerText.includes("这里再慢一点")');

        // 正式 4 秒，单卡和方案都延长到 8 秒。在同一个十秒标尺上拖选第 5–7 秒。
        const checkPreviewRangeVoice = async (plan: string | undefined) => {
          const result = await callDirector(host, 'edit_timeline', {
            summary: '延长片尾',
            ...(plan && { plan }),
            commands: [
              { type: 'add_clip', trackId: 'cue', clip: voiceClip('extra', '片尾', 240000) },
            ],
          });
          assert('card' in result && result.card);
          const { cardId, plan: group } = result.card;
          const review = group
            ? { type: 'review_plan' as const, planId: group.id, cardIds: [cardId] }
            : { type: 'review_card' as const, cardId };
          await host.dispatch({ ...review, action: 'preview' });
          await wait(`document.querySelector('[data-clip-id="extra"]')`);
          await dom(
            'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())))',
          );
          const box = await dom(
            '(()=>{const r=' +
              byLabel('时间标尺') +
              '.getBoundingClientRect();return {left:r.left,width:r.width,y:Math.round(r.y+r.height/2)}})()',
          );
          for (const type of ['mouseDown', 'mouseMove', 'mouseUp'] as const) {
            win.webContents.sendInputEvent({
              type,
              button: 'left',
              clickCount: 1,
              x: Math.round(box.left + box.width * (type === 'mouseDown' ? 0.5 : 0.7)),
              y: box.y,
              modifiers: type === 'mouseMove' ? ['leftbuttondown'] : [],
            });
            await delay(50);
          }
          await wait(`document.querySelector('[aria-label="待发送引用"] [data-selected]')`);
          (await hold())();
          await wait(input + '?.textContent==="这里慢一点"');
          await wait('document.body.innerText.includes("这段还在待审修改里")');
          assert.equal(host['current']?.editor.repo.work.annotations.length, 3);
          await click('直接发给导演');
          await wait('!' + byLabel('停止生成') + ' && ' + input + '.textContent===""');
          const prompt = readFileSync(received, 'utf8');
          assert.match(prompt, /试看.*5\.0–7\.0 秒/);
          assert.doesNotMatch(prompt, /annotationId/);
          assert.equal(host['current']?.editor.repo.work.annotations.length, 3);
          await host.dispatch({ ...review, action: 'end_preview' });
          await host.dispatch({ type: 'review_card', cardId, action: 'reject' });
        };
        for (const plan of [undefined, '延长方案']) await checkPreviewRangeVoice(plan);
        await host.dispatch({
          type: 'save_speech_recognition',
          config: { driver: 'openai_plugin' },
        });
        // 拒绝方案后面板会重排，必须等新快照生效再取得按钮坐标。固定延迟可能点中旧位置。
        await wait('document.body.innerText.includes("延长方案」已失效")');
        await wait(byLabel('按住说话') + '?.disabled===false');
        await dom(
          'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())))',
        );
        const mic = await point('按住说话');
        for (const type of ['mouseDown', 'mouseUp'] as const)
          win.webContents.sendInputEvent({ type, button: 'left', clickCount: 1, ...mic });
        await wait('document.body.innerText.includes("请先配置语音识别")');
        await host.dispatch({
          type: 'configure_plugin',
          pluginId: 'openai_speech',
          enabled: true,
          settings: { baseUrl: 'https://voice.example.test/api', apiKey: 'synthetic-A' },
        });
        await delay(80);
        const consent = 'document.querySelector(\'[role="dialog"]\')';
        (await hold())();
        await wait(consent + '?.innerText.includes("https://voice.example.test")');
        await capture('light-consent');
        assert.equal(uploads, 0);
        await click('关闭窗口');
        assert.equal(uploads, 0);
        (await hold())();
        await wait(consent);
        await dom(consent + '.querySelector(\'[type="submit"]\').click()');
        await wait(input + '?.textContent==="加上转场"');
        assert.equal(uploads, 1);
        await edit('');
        (await hold())();
        await wait(consent);
        await dom(consent + '.querySelector(\'[role="checkbox"]\').click()');
        await wait(consent + '.querySelector(\'[aria-checked="true"]\')');
        await dom(consent + '.querySelector(\'[type="submit"]\').click()');
        await wait(input + '?.textContent==="加上转场"');
        assert.equal(uploads, 2);
        await edit('');
        (await hold())();
        await wait(input + '?.textContent==="加上转场"');
        assert.equal(uploads, 3);
        assert.equal(authorization[2], 'Bearer synthetic-A');
        await edit('');
        await host.dispatch({
          type: 'configure_plugin',
          pluginId: 'openai_speech',
          enabled: true,
          settings: { baseUrl: 'https://other.example.test/api', apiKey: '' },
        });
        await delay(100);
        (await hold())();
        await wait(consent + '?.innerText.includes("https://other.example.test")');
        await dom(consent + '.querySelector(\'[type="submit"]\').click()');
        await wait(input + '?.textContent==="加上转场"');
        assert.equal(authorization[3], null);
        assert.equal(currentWork(host).annotations.length, 3);
      } finally {
        unsubscribe();
        win.destroy();
      }
    },
    {
      pluginFetch: async (_, init) => {
        authorization.push(new Headers(init?.headers).get('authorization'));
        uploads++;
        return Response.json({ words: [{ word: '加上转场', start: 0, end: 0.1 }] });
      },
    },
  );
}
app.on('window-all-closed', () => {});
app
  .whenReady()
  .then(run)
  .then(
    () => app.exit(0),
    (err) => {
      console.error(err);
      app.exit(1);
    },
  );
