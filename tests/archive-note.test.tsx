import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { InlineNote, Note, withoutRepeatedTitle } from "../src/ui/board/archive/note";

describe("Archive notes", () => {
  it("renders supported inline marks without interpreting block markers in a title", () => {
    const html = renderToStaticMarkup(<InlineNote text="# **Release** _now_ with `**literal**`" />);
    expect(html).toBe("# <strong>Release</strong> <em>now</em> with <code>**literal**</code>");
  });

  it("preserves unmatched marks and underscores inside identifiers", () => {
    const text = "2 ** 3, a_b_c, an *unclosed mark and `unfinished code";
    expect(renderToStaticMarkup(<Note text={text} />)).toBe(`<p>${text}</p>`);
  });

  it("renders HTML and links as plain text, never elements or clickable destinations", () => {
    const html = renderToStaticMarkup(<Note text={'<img src=x onerror="alert(1)">\n[link](https://example.test)'} />);
    expect(html).toBe("<p>&lt;img src=x onerror=&quot;alert(1)&quot;&gt;<br/>[link](https://example.test)</p>");
  });

  it("keeps nested lists, headings, paragraphs and line breaks in order", () => {
    const body = "# Checks\r\n\r\nFirst line\r\nsecond line\r\n\r\n- Build\r\n  3. **Compile**\r\n  4. Test\r\n- Ship\r\n\r\nDone.";
    expect(renderToStaticMarkup(<Note text={body} />)).toBe(
      '<p><strong>Checks</strong></p><p>First line<br/>second line</p><ul><li>Build<ol start="3"><li><strong>Compile</strong></li><li>Test</li></ol></li><li>Ship</li></ul><p>Done.</p>',
    );
  });

  it("does not render a blank closing note as a formatted block", () => {
    expect(renderToStaticMarkup(<Note text={"  \n\t"} />)).toBe("");
  });

  it("removes a first line matching either title, but leaves later mentions and partial matches alone", () => {
    const titles = ["Review round", "Export settings"];
    expect(withoutRepeatedTitle("\n### Review round\r\n\r\nSummary\nReview round", ...titles)).toBe("Summary\nReview round");
    expect(withoutRepeatedTitle("Export settings\nSummary", ...titles)).toBe("Summary");
    expect(withoutRepeatedTitle("## Export settings", ...titles)).toBe("");
    expect(withoutRepeatedTitle("# Export settings follow-up\nSummary", ...titles)).toBe("# Export settings follow-up\nSummary");
  });
});
