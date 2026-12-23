import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import { ScrollArea } from "./scroll-area";

it("renders the viewport without a style element, whose removal makes WebKit rebuild every style", () => {
  const markup = renderToStaticMarkup(createElement(ScrollArea, null, createElement("p", null, "row")));
  expect(markup).toContain("data-radix-scroll-area-viewport");
  expect(markup).toContain("<p>row</p>");
  expect(markup).not.toContain("<style");
});
