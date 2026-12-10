import { describe, expect, it } from "vitest";
import { ApprovalRecordSchema, approvalState, canonicalJson, digestBrief } from "../src/shared/approvals";

const grantedAt = "2026-12-10T12:00:00.000Z";
const expiresAt = "2026-12-11T12:00:00.000Z";
const digest = `sha256:${"a".repeat(64)}`;
const common = {
  version: 1,
  id: "APR-deadbeef",
  principal: { type: "owner", via: "panel", osUser: "owner" },
  grantedAt,
  status: "granted",
  usedBy: null,
  history: [{ at: grantedAt, action: "approval-granted", by: "owner", note: "" }],
  mac: "b".repeat(64),
};
const plan = {
  ...common,
  kind: "plan",
  scope: { repo: "repo", planPath: "docs/plans/feature.md", phase: 1 },
  authority: { policy: "owner-v1", allows: ["start-plan"] },
  planDigest: digest,
  expiresAt,
};
const gate = {
  ...common,
  kind: "gate",
  scope: { repo: "repo", itemId: "WI-0001", blockId: "release", visitAt: grantedAt },
  authority: { policy: "owner-v1", allows: ["pass-gate"] },
  expiresAt: null,
};
const brief = {
  ...common,
  kind: "brief",
  scope: { repo: "repo" },
  authority: { policy: "owner-v1", allows: ["confirm-brief"] },
  briefDigest: digest,
  expiresAt,
};

describe("approval record contract", () => {
  it("hashes canonical UTF-8 bytes independent of key insertion order", () => {
    const value = { items: [{ z: false, 2: "two", 10: "ten", a: null }, 3], a: "é" };
    expect(canonicalJson(value)).toBe('{"a":"é","items":[{"10":"ten","2":"two","a":null,"z":false},3]}');
    expect(digestBrief(value)).toBe("sha256:d257fe30e09c1f7a4280da44f7533844caed1bcf5b3c57674df5a1e30226f1eb");
    expect(digestBrief({ a: "é", items: [{ a: null, 10: "ten", 2: "two", z: false }, 3] })).toBe(digestBrief(value));
    expect(digestBrief({ omit: undefined })).toBe("sha256:44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a");
    expect(digestBrief({ ...value, items: [...value.items].reverse() })).not.toBe(digestBrief(value));
  });

  it("derives expiry at the boundary, staleness from current bytes, and never changes terminal state", () => {
    const record = ApprovalRecordSchema.parse(plan);
    expect(approvalState(record, Date.parse(expiresAt) - 1, { planDigest: digest })).toBe("granted");
    expect(approvalState(record, Date.parse(expiresAt) - 1, { planDigest: null })).toBe("stale");
    expect(approvalState(record, Date.parse(expiresAt), { planDigest: digest })).toBe("expired");
    const used = ApprovalRecordSchema.parse({ ...plan, status: "used", usedBy: { kind: "kickoff", runId: "R00000001", at: grantedAt } });
    expect(approvalState(used, Date.parse(expiresAt), { planDigest: null })).toBe("used");
  });

  it("keeps a gate grant live across clock expiry but not across visits", () => {
    const record = ApprovalRecordSchema.parse(gate);
    const later = Date.parse("2027-01-10T12:00:00.000Z");
    expect(approvalState(record, later, { openVisitAt: grantedAt })).toBe("granted");
    expect(approvalState(record, later, { openVisitAt: null })).toBe("stale");
    expect(approvalState(record, later, { openVisitAt: expiresAt })).toBe("stale");
  });

  it("accepts a dormant brief with no item or block and rejects cross-kind fields and authority", () => {
    expect(ApprovalRecordSchema.parse(brief)).toEqual(brief);
    expect(ApprovalRecordSchema.safeParse({ ...brief, scope: { ...brief.scope, itemId: "WI-0001" } }).success).toBe(true);
    for (const invalid of [
      { ...brief, kind: "other" },
      { ...brief, scope: { ...brief.scope, blockId: "release" } },
      { ...plan, authority: gate.authority },
      { ...gate, planDigest: digest },
      { ...gate, expiresAt },
      { ...plan, expiresAt: null },
      { ...plan, status: "used" },
      { ...gate, status: "used", usedBy: { kind: "kickoff", runId: "R00000001", at: grantedAt } },
    ]) expect(ApprovalRecordSchema.safeParse(invalid).success).toBe(false);
  });
});
