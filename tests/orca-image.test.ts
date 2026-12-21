import { expect, it, vi } from "vitest";
import { imageDataUrl } from "../src/ui/orca";
import { createThumbLoader } from "../src/ui/evidence/use-thumb";
import type { ThumbResult } from "../src/ui/evidence/data";

const image = { ok: true, dataUrl: "data:image/png;base64,QQ==" } as const;

it.each(["png", "jpeg", "webp"])("passes a %s data URL unchanged", mime => {
  const url = `data:image/${mime};base64,AA+/AA==`;
  expect(imageDataUrl(url)).toBe(url);
});

it.each([null, {}, "file:///screen.png", "http://example.org", "javascript:alert(1)", "data:image/svg+xml;base64,AAAA",
  "data:image/png;base64,", "data:image/png;base64,AAAA=", "data:image/png;base64,AA$=", "data:image/png,AAAA", "data:image/png;base64,A==="])("rejects %j", value => {
  expect(imageDataUrl(value)).toBeUndefined();
});

it("queues at three, coalesces subscribers and drops queued and in-flight work after unmount", async () => {
  const finish: ((result: ThumbResult) => void)[] = [];
  const request = vi.fn(() => new Promise<ThumbResult>(resolve => finish.push(resolve)));
  const load = createThumbLoader(request);
  const unmounted = vi.fn();
  expect(request).not.toHaveBeenCalled();
  const cancel = load("a", "1", unmounted);
  const seen = vi.fn();
  load("a", "1", seen);
  const drop = load("a", "2", unmounted);
  load("a", "3", seen);
  const queued = load("a", "4", unmounted);
  load("b", "1", seen);
  expect(request).toHaveBeenCalledTimes(3);
  cancel?.(); drop?.(); queued?.();
  finish[0]!(image); finish[1]!(image);
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(4));
  expect(request).toHaveBeenLastCalledWith({ runId: "b", id: "1", size: "thumb" });
  expect(seen).toHaveBeenCalledWith(image);
  expect(unmounted).not.toHaveBeenCalled();
  finish[2]!(image); finish[3]!(image);
});

it("evicts the oldest of 60 and separates runs", async () => {
  const request = vi.fn(async () => image);
  const load = createThumbLoader(request);
  const read = (run: string, id: string) => new Promise(resolve => load(run, id, resolve));
  for (let i = 0; i < 61; i++) await read("a", String(i));
  await read("a", "1");
  expect(request).toHaveBeenCalledTimes(61);
  await read("a", "0");
  await read("b", "1");
  expect(request).toHaveBeenCalledTimes(63);
});

it("never caches a rejected URL or failure and re-asks once per retry including decode errors", async () => {
  const request = vi.fn<() => Promise<ThumbResult>>().mockResolvedValueOnce({ ok: true, dataUrl: "file:///x" })
    .mockRejectedValueOnce(new Error("offline")).mockResolvedValue(image);
  const load = createThumbLoader(request);
  const read = (retry: boolean) => new Promise(resolve => load("r", "s", resolve, retry));
  expect(await read(false)).toEqual({ ok: false, reason: "read-failed" });
  expect(await read(true)).toEqual({ ok: false, reason: "read-failed" });
  expect(await read(true)).toEqual(image);
  expect(await read(true)).toEqual(image);
  expect(request).toHaveBeenCalledTimes(4);
});
