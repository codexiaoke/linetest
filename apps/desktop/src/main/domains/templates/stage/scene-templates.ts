import {
  formatSceneTemplateHeader,
  hasVariableReference,
  isBuiltinHtmlTemplateId,
  isContainerTemplateId,
  isNewsProductOverlayId,
  isOverlayTemplateId,
  isPrincipleTemplateId,
  isSceneTemplateId,
  resolveTemplateProps,
  SCENE_TEMPLATE_CATALOG,
  type CustomScene,
  type EditProposal,
  type SceneTemplateId,
  type TemplateId,
  type VideoToolInput,
  type WorkDocument,
  type WorkVariable,
} from '@linetest/contracts';
import { compileCustomSceneModule } from '@linetest/scene-runtime';
import { loadRawCustomScene } from '../../../infra/media/custom-scene-compiler.js';
import {
  buildBuiltinHtmlTemplate,
  validateBuiltinHtmlTemplateProps,
} from '../html-builtin/index.js';
import { buildContainerTemplate } from '../overlay/container-templates.js';
import {
  boundNewsProductSourceIdentity,
  buildNewsProductSource,
} from '../overlay/news-product-templates.js';
import { buildOverlayTemplate } from '../overlay/overlay-templates.js';
import { buildPrincipleTemplate } from '../principle/principle-templates.js';
import { STAGE_TEMPLATE_DEFINITIONS } from './stage-catalog.js';

type SceneProps = VideoToolInput<'propose_custom_scene'>['props'];

/**
 * 从公共目录取运行时和时长，每次插入独立源码与可持久化的默认参数（支持外部覆盖 props）。
 * - 原理模板（`category === 'principle'`）统一委托 `principle-templates.ts`（含公共绘图底座与严格 Zod 校验）；
 * - 透明包装模板按独立参数契约校验，生成仅覆盖人物周围留白的局部画面；
 * - 舞台模板（`category === 'stage'`）保持原有浅合并行为不变。
 */
export function buildSceneTemplate(
  templateId: SceneTemplateId,
  customProps?: Readonly<SceneProps>,
) {
  if (isContainerTemplateId(templateId)) return buildContainerTemplate(templateId, customProps);
  if (isPrincipleTemplateId(templateId)) return buildPrincipleTemplate(templateId, customProps);
  if (isOverlayTemplateId(templateId)) return buildOverlayTemplate(templateId, customProps);
  const meta = SCENE_TEMPLATE_CATALOG.find((entry) => entry.id === templateId);
  if (!meta) throw new Error('未知舞台模板：' + templateId);
  const definition = STAGE_TEMPLATE_DEFINITIONS[templateId];
  return {
    meta,
    code: `${formatSceneTemplateHeader(templateId)}\n${definition.body}`,
    defaultProps: customProps
      ? { ...definition.defaultProps, ...customProps }
      : definition.defaultProps,
  };
}

/** 提案、分镜和模板刷新都用当前值构造并试跑画面，持久化时仅把带引用的字段还原。 */
export function buildWorkTemplate(
  templateId: TemplateId,
  props: SceneProps | undefined,
  variables: readonly WorkVariable[] | undefined,
  clipTitle: string,
) {
  // 旧物化器只能重建登记过的源码，不允许把未知画件当作舞台模板。
  if (!isSceneTemplateId(templateId)) throw new Error('尚未接入该画件模板：' + templateId);
  if (!props || !hasVariableReference(props)) {
    const template = buildSceneTemplate(templateId, props);
    // 自动选位发生在源码生成之后。与变量绑定共用准备态布局，避免静态源码固守默认位置。
    if (
      isNewsProductOverlayId(templateId) &&
      props?.placement === undefined &&
      typeof template.defaultProps.placement === 'string'
    )
      return {
        ...template,
        ...buildNewsProductSource(templateId, template.defaultProps, true),
        storedProps: template.defaultProps,
      };
    return { ...template, storedProps: template.defaultProps };
  }
  try {
    const resolved = resolveTemplateProps(templateId, props, variables);
    const template = isNewsProductOverlayId(templateId)
      ? { ...buildNewsProductSource(templateId, resolved, true), defaultProps: resolved }
      : buildSceneTemplate(templateId, resolved);
    const storedProps = { ...template.defaultProps };
    for (const [key, value] of Object.entries(props)) {
      if (hasVariableReference(value)) storedProps[key] = value;
    }
    return { ...template, storedProps };
  } catch (error) {
    throw new Error(
      `片段「${clipTitle}」：${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

function matchesNewsProductTemplateSource(
  source: string,
  expectedCode: string,
  payload: Pick<CustomScene, 'props'> & { readonly templateId: SceneTemplateId },
  context: { readonly values: readonly WorkVariable[]; readonly label: string },
): boolean {
  if (hasVariableReference(payload.props)) {
    return boundNewsProductSourceIdentity(source) === boundNewsProductSourceIdentity(expectedCode);
  }
  if (typeof payload.props.placement !== 'string') return false;
  // 自动选位把最终位置写进候选，源码却在选位前生成。还原该输入后仍须全文一致，
  // 不能让另一位置的静态源码或补了绑定的固化布局冒充动态模板。
  const automatic = { ...payload.props };
  delete automatic.placement;
  const rebuilt = buildWorkTemplate(payload.templateId, automatic, context.values, context.label);
  return source === rebuilt.code;
}

function verifyBuiltinHtmlSource(
  source: string,
  payload: CustomScene & { readonly templateId: TemplateId },
  values: readonly WorkVariable[],
): void {
  const built = buildBuiltinHtmlTemplate(payload.templateId, payload.props);
  const resolved = resolveTemplateProps(payload.templateId, built.props, values);
  const checked = validateBuiltinHtmlTemplateProps(payload.templateId, resolved);
  if (!checked.ok) throw new Error(checked.message);
  if (payload.runtime !== 'html' || source !== built.source) {
    throw new Error(
      '模板「' +
        payload.templateId +
        '」的源码、运行时版本或布局与候选不符，请用 propose_scene 重新生成模板',
    );
  }
}

function verifyTakeTemplateSource(
  directory: string,
  payload: CustomScene,
  label: string,
  values: readonly WorkVariable[],
): void {
  const { templateId, path, runtime, props } = payload;
  if (!templateId) return;
  const source = loadRawCustomScene(directory, path);
  if (isBuiltinHtmlTemplateId(templateId)) {
    verifyBuiltinHtmlSource(source, { ...payload, templateId }, values);
    return;
  }
  // 个人或外部模板包画件不依赖旧 31 套生成器，但仍须通过词法沙箱与变量解析校验。
  if (!isSceneTemplateId(templateId)) {
    resolveTemplateProps(templateId, props, values);
    compileCustomSceneModule(source, runtime ?? 'svg');
    return;
  }
  const expected = buildWorkTemplate(templateId, props, values, label);
  const matches =
    source === expected.code ||
    (isNewsProductOverlayId(templateId) &&
      matchesNewsProductTemplateSource(
        source,
        expected.code,
        { templateId, props },
        { values, label },
      ));
  if (runtime !== expected.meta.runtime || !matches) {
    throw new Error(
      '模板「' +
        templateId +
        '」的源码、运行时版本或布局与候选不符，请用 propose_scene 重新生成模板',
    );
  }
}

/** 每次新增候选均按当前模板重新生成源码比对，版本注释本身不能证明身份。
 * 已发布路径也能经通用命令复用，制卡后调参、试看、接受需重新核对。
 */
export function assertTemplateSources(
  directory: string,
  work: WorkDocument,
  proposal: EditProposal,
) {
  const variables = new Map(work.variables?.map((v) => [v.id, v]));
  for (const command of proposal.commands) {
    if (command.type === 'set_variable') variables.set(command.variable.id, command.variable);
    if (command.type === 'remove_variable') variables.delete(command.variableId);
    if (command.type !== 'add_clip' && command.type !== 'add_take') continue;
    const takes = command.type === 'add_clip' ? command.clip.takes : [command.take];
    const values = [...variables.values()];
    for (const { payload, label } of takes) {
      if (payload.kind !== 'custom_scene' || !payload.templateId) continue;
      verifyTakeTemplateSource(directory, payload, label, values);
    }
  }
}
