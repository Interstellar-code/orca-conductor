import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { buildFlowModel } from "../src/ui/board/workstreams/model";
import { FlowCanvas } from "../src/ui/board/workstreams/canvas";
import { flowFixtures } from "../dev/board-workstreams-fixtures";

describe("workstream canvas", () => {
  it("renders saved blocks and live state as accessible controls", () => {
    const html = renderToStaticMarkup(<FlowCanvas model={buildFlowModel(flowFixtures.development)} fitKey={0} selectedId={null} onSelect={() => {}} onCross={() => {}} />);
    expect(html).toContain("Planning");
    expect(html).toContain("Stage 1");
    expect(html).toContain("1 item · working");
    expect(html).toContain('role="button"');
  });

  it("does not show live chips when runs are hidden", () => {
    const html = renderToStaticMarkup(<FlowCanvas model={buildFlowModel({ ...flowFixtures.development, showRuns: false })} fitKey={0} selectedId={null} onSelect={() => {}} onCross={() => {}} />);
    expect(html).not.toContain("1 item · working");
    expect(html).toContain("Planning");
  });
});
