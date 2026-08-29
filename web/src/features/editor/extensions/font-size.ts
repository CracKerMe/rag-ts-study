import { Extension } from '@tiptap/core';

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    fontSize: {
      /** 给选区设字号，值带单位（如 "14pt" / "16px"） */
      setFontSize: (size: string) => ReturnType;
      /** 清掉选区上的字号，回落到页面设置里该段落级别的字号 */
      unsetFontSize: () => ReturnType;
    };
  }
}

/**
 * 选区级字号。
 *
 * @tiptap/extension-text-style 只带了 color / fontFamily 两个属性，字号得自己挂上去；
 * 挂在 textStyle 上（而不是新开一个 mark）是为了让字体、颜色、字号共用同一个 <span>，
 * 导出 HTML 时不会套出三层嵌套。
 */
export const FontSize = Extension.create({
  name: 'fontSize',

  addOptions() {
    return { types: ['textStyle'] };
  },

  addGlobalAttributes() {
    return [
      {
        types: this.options.types as string[],
        attributes: {
          fontSize: {
            default: null,
            parseHTML: (element: HTMLElement) => element.style.fontSize || null,
            renderHTML: (attributes: Record<string, unknown>) =>
              attributes.fontSize ? { style: `font-size: ${String(attributes.fontSize)}` } : {},
          },
        },
      },
    ];
  },

  addCommands() {
    return {
      setFontSize:
        (size: string) =>
        ({ chain }) =>
          chain().setMark('textStyle', { fontSize: size }).run(),
      unsetFontSize:
        () =>
        ({ chain }) =>
          chain().setMark('textStyle', { fontSize: null }).removeEmptyTextStyle().run(),
    };
  },
});
