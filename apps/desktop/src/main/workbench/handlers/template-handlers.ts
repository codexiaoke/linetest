/** 宿主尚未装配目录与提案生成，必须在修改作品或创建目录之前失败。 */
export function unavailableTemplates(): never {
  throw new Error('模板目录与一键换肤尚未接入工作台');
}

/** 目录刷新与打开的作品无关。 */
export const templateAppHandlers = { refresh_template_catalog: unavailableTemplates };

/** 换肤和插入仍须经过打开作品的生命周期门禁。 */
export const templateWorkHandlers = {
  apply_style_kit: unavailableTemplates,
  insert_component_template: unavailableTemplates,
};
