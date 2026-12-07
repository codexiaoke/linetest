/** 按成片 sRGB 底色的相对亮度选择纹理和语法高亮对比度。 */
export function isDarkBackground(background: string) {
  const linear = (offset: number) => {
    const channel = parseInt(background.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * linear(1) + 0.7152 * linear(3) + 0.0722 * linear(5);
  return luminance < 0.179;
}
