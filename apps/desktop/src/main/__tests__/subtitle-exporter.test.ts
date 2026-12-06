import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { voiceClip, withMediaWork } from './media-fixtures.js';

it('字幕按采用候选与绝对挂靠时间排序，跳过空词和其他轨；SRT/VTT 完整原子落盘', async () => {
  await withMediaWork(async (host, directory, root) => {
    const add = (trackId: string, clip: ReturnType<typeof voiceClip>) =>
      host.dispatch({ type: 'command', command: { type: 'add_clip', trackId, clip } });
    const first = voiceClip('first', '第一句', 60000);
    first.range.endTick = 90000;
    first.cues.push({ id: 'end', label: '节点', atTick: 30000 });
    const anchored = voiceClip('second', '  Hello <world> &\n\n再见！  ', 0);
    anchored.anchor = { targetClipId: 'first', cueId: 'end', offsetTicks: 60 };
    anchored.range.endTick = 90;
    await add('voice', anchored);
    await add('voice', first);
    await add('voice', voiceClip('blank', '   '));
    await add('main', voiceClip('visual', '不能入字幕'));
    const srt = join(directory, '___字幕 A.srt');
    writeFileSync(srt, '旧字幕');
    await host.dispatch({ type: 'export_subtitles' });
    expect(readFileSync(srt, 'utf8')).toBe(
      '1\n00:00:01,000 --> 00:00:01,500\n第一句\n\n2\n00:00:01,501 --> 00:00:01,503\nHello <world> &\n再见！\n',
    );
    const vtt = join(root, '字幕.vtt');
    await host.dispatch({ type: 'export_subtitles', outputPath: vtt, format: 'vtt' });
    expect(readFileSync(vtt, 'utf8')).toBe(
      'WEBVTT\n\n00:00:01.000 --> 00:00:01.500\n第一句\n\n00:00:01.501 --> 00:00:01.503\nHello &lt;world&gt; &amp;\n再见！\n',
    );
    expect(readdirSync(directory).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    const manifest = readFileSync(join(directory, 'linetest.json'), 'utf8');
    await expect(
      host.dispatch({ type: 'export_subtitles', outputPath: join(directory, 'linetest.json') }),
    ).rejects.toThrow('后缀');
    expect(readFileSync(join(directory, 'linetest.json'), 'utf8')).toBe(manifest);
  });
});
