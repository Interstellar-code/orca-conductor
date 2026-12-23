import { expect, type Locator } from "@playwright/test";

/** WCAG contrast of each match against what is painted behind it, counting inherited opacity. SVG text is measured
 *  by its fill against the halo (stroke) painted under it. */
export async function contrastRatios(text: Locator): Promise<number[]> {
  await expect(text.first()).toBeVisible();
  return text.evaluateAll((nodes) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const pixel = canvas.getContext("2d")!;
    const luminance = () => {
      const [r, g, b] = Array.from(pixel.getImageData(0, 0, 1, 1).data.slice(0, 3), (channel) => {
        const s = channel / 255;
        return s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4;
      });
      return .2126 * r + .7152 * g + .0722 * b;
    };
    const paint = (color: string, alpha = 1) => {
      pixel.globalAlpha = alpha;
      pixel.fillStyle = color;
      pixel.fillRect(0, 0, 1, 1);
      pixel.globalAlpha = 1;
    };
    return nodes.map((node) => {
      const backgrounds: string[] = [];
      let opacity = 1;
      for (let ancestor: Element | null = node; ancestor; ancestor = ancestor.parentElement) {
        const style = getComputedStyle(ancestor);
        backgrounds.unshift(style.backgroundColor);
        opacity *= Number(style.opacity);
      }
      const style = getComputedStyle(node);
      const svg = node instanceof SVGElement;
      pixel.clearRect(0, 0, 1, 1);
      paint("white");
      for (const color of backgrounds) paint(color);
      if (svg && style.stroke !== "none") paint(style.stroke);
      const bg = luminance();
      paint(svg ? style.fill : style.color, opacity);
      const fg = luminance();
      return (Math.max(fg, bg) + .05) / (Math.min(fg, bg) + .05);
    });
  });
}

export async function expectReadable(text: Locator, what: string): Promise<void> {
  for (const [index, ratio] of (await contrastRatios(text)).entries()) {
    expect(ratio, `${what} #${index + 1} contrast`).toBeGreaterThanOrEqual(4.5);
  }
}
