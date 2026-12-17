import { it, expect } from 'vitest';
import { compileCustomSceneModule } from '@linetest/scene-runtime';
import { transpileCustomSceneSource } from '../../infra/media/custom-scene-compiler.js';
import { buildSceneTemplate } from '../../domains/templates/stage/scene-templates.js';
it('3 套新增矢量图标 Canvas 2D 模板支持参数合并且通过沙箱编译', () => {
  for (const id of [
    'canvas_chapter_title',
    'canvas_metric_hero',
    'canvas_flow_pipeline',
  ] as const) {
    const built = buildSceneTemplate(id, { title: '自定义标题', icon: 'cpu' });
    expect(built.meta.runtime).toBe('canvas2d');
    expect(built.defaultProps.title).toBe('自定义标题');
    const transpiled = transpileCustomSceneSource(built.code, `scenes/${id}.ts`, 'canvas2d');
    const mod = compileCustomSceneModule(transpiled, 'canvas2d');
    expect(typeof mod.renderFrame).toBe('function');
  }
});
