import { describe, expect, it, vi } from "vitest";

vi.mock("./renderer-pool", () => ({ configureRendererPool: () => {} }));

import { createOutputFlow } from "./use-terminal-session";

const KB = 1024;

describe("createOutputFlow", () => {
  it("enables flow control on open and reports output that arrived before it", () => {
    const ack = vi.fn();
    const flow = createOutputFlow(ack);
    flow.parse(300 * KB)();
    expect(ack).not.toHaveBeenCalled();
    flow.opened(7);
    expect(ack.mock.calls).toEqual([[7, 300 * KB]]);
  });

  it("acknowledges parsed output in batches", () => {
    const ack = vi.fn();
    const flow = createOutputFlow(ack);
    flow.opened(1);
    ack.mockClear();
    const first = flow.parse(100 * KB);
    const second = flow.parse(100 * KB);
    first();
    expect(ack).not.toHaveBeenCalled();
    second();
    expect(ack.mock.calls).toEqual([[1, 200 * KB]]);
  });

  it("releases unparsed output once when the terminal loses its renderer", () => {
    const ack = vi.fn();
    const flow = createOutputFlow(ack);
    flow.opened(1);
    ack.mockClear();
    const late = flow.parse(500 * KB);
    flow.settle();
    late();
    flow.settle();
    expect(ack.mock.calls).toEqual([[1, 500 * KB]]);
  });
});
