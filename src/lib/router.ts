import { createMemoryHistory, createRouter } from "@tanstack/react-router";
import { useUiStore } from "@/lib/ui-store";
import { routeTree } from "../routeTree.gen";

export const router = createRouter({
  routeTree,
  history: createMemoryHistory({ initialEntries: ["/"] }),
});

const { navigate } = router;
router.navigate = ((options) => {
  useUiStore.getState().closePages();
  return navigate(options);
}) as typeof navigate;

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
