import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  emitThreadShell,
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

it("lists a delegated task under an expert as its topic, which comes forward when it waits", async () => {
  // A fork's id ends in `:fork`, which keys must keep intact.
  const expert = {
    ...threadWithHistory("expert:fork", 1),
    title: "Expert thread",
    pinnedAt: DateTime.makeUnsafe("2026-03-17T19:12:28.000Z"),
    latestUserMessageAt: DateTime.makeUnsafe("2099-01-01T00:00:00.000Z"),
  };
  const task = {
    ...threadWithHistory("expert-task", 1),
    title: "Expert task",
    delegatedFrom: expert.id,
  };
  using _environment = installFakeEnvironment([expert, task]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1400, 900);
  const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });

  const toggle = page.getByTestId("sidebar-expert-topics-toggle");
  await expect.element(page.getByTestId("sidebar-row-expert")).toBeVisible();
  await expect.element(toggle).toHaveAccessibleName("Show 1 topic");
  const topic = page.getByTestId("sidebar-row-topic");
  await expect.element(topic).not.toBeInTheDocument();
  await userEvent.click(toggle);
  await expect.element(topic).toBeVisible();
  expect(topic.element().textContent).toContain("Expert task");

  // Waiting for the user, it leaves the expert's fold for its own row.
  await emitThreadShell({ ...task, pendingRequestKind: "user_input" });
  await expect.element(topic).not.toBeInTheDocument();
  await expect
    .element(page.getByTestId("sidebar-row-card").filter({ hasText: "Expert task" }))
    .toBeVisible();
});
