import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  emitThreadShell,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

it("nests a delegated task's row under its listed parent, and lists it on its own once the parent is archived", async () => {
  const parent = { ...threadWithHistory("parent", 1), title: "Parent thread" };
  const task = {
    ...threadWithHistory("task", 1),
    title: "Delegated task",
    delegatedFrom: parent.id,
    pendingRequestKind: "user_input" as const,
  };
  using _environment = installFakeEnvironment([parent, task, threadWithHistory("other", 1)]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1400, 900);
  const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });

  const subThread = page.getByTestId("sidebar-row-subthread");
  await expect.element(subThread).toBeVisible();
  expect(subThread.element().textContent).toContain("Delegated task");
  await expect.element(subThread).toHaveAttribute("aria-label", expect.stringContaining("Input"));
  // Directly below its parent's row.
  const rows = () =>
    [...document.querySelectorAll<HTMLElement>("[data-sidebar-row]")].map(
      (row) => row.dataset.sidebarRow,
    );
  const parentKey = `${ENVIRONMENT_ID}:${parent.id}`;
  const taskKey = `${ENVIRONMENT_ID}:${task.id}`;
  expect(rows().indexOf(taskKey)).toBe(rows().indexOf(parentKey) + 1);

  await userEvent.click(subThread);
  await vi.waitFor(() => expect(router.state.location.pathname).toContain(String(task.id)));
  await expect.element(subThread).toHaveAttribute("aria-current", "page");

  await emitThreadShell({ ...parent, archived: true });
  await expect.element(subThread).not.toBeInTheDocument();
  await vi.waitFor(() => expect(rows()).toContain(taskKey));
});
