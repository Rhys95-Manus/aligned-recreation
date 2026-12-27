import React, { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { renderToPipeableStream } from "react-dom/server";
import { PassThrough } from "node:stream";
import { build } from "esbuild";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router as WouterRouter } from "wouter";
import Pricing, { PricingPlanAction } from "../client/src/pages/Pricing";
import Categories from "../client/src/pages/Categories";
import Subcategories from "../client/src/pages/Subcategories";
import Motions from "../client/src/pages/Motions";
import { categoriesData } from "../client/src/lib/motionsData";

// Isolate unrelated providers and heavy analysis/replay code, not Wouter or
// the product pages under test. Classic JSX in Vitest needs a React global.
vi.mock("../client/src/components/Header", () => ({
  default: () => createElement("header", null, "Aligned Motion"),
}));
vi.mock("../client/src/pages/Home", () => ({
  default: () => createElement("main", null, "Home route"),
}));
vi.mock("../client/src/pages/Analysis", () => ({
  default: () => createElement("main", null, "Analysis route"),
}));
vi.mock("../client/src/pages/ReferenceReplay", () => ({
  default: () => createElement("main", null, "Replay route"),
}));
vi.mock("../client/src/pages/SessionHistory", () => ({ default: () => null }));
vi.mock("../client/src/pages/Community", () => ({ default: () => null }));
vi.mock("../client/src/pages/AudioSettings", () => ({ default: () => null }));
vi.mock("../client/src/pages/TermsOfService", () => ({ default: () => null }));
vi.mock("../client/src/pages/PrivacyPolicy", () => ({ default: () => null }));

const diagnostics = vi.hoisted(() => ({ moduleLoads: 0, renders: 0 }));
vi.mock("../client/src/pages/MocapPreview", () => {
  diagnostics.moduleLoads += 1;
  return {
    default: () => {
      diagnostics.renders += 1;
      return createElement("main", null, "Development mocap diagnostic");
    },
  };
});

beforeEach(() => {
  vi.stubGlobal("React", React);
  diagnostics.moduleLoads = 0;
  diagnostics.renders = 0;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function renderAt(page: ReactElement, path = "/pricing") {
  return renderToStaticMarkup(createElement(WouterRouter, { ssrPath: path }, page));
}

// Streaming SSR resolves React.lazy, so the assertions exercise the actual
// diagnostic route instead of merely accepting a Suspense loading fallback.
function renderResolved(page: ReactElement): Promise<string> {
  return new Promise((resolve, reject) => {
    const output = new PassThrough();
    const chunks: Buffer[] = [];
    output.on("data", (chunk: Buffer) => chunks.push(chunk));
    output.on("end", () => resolve(Buffer.concat(chunks).toString()));
    output.on("error", reject);
    const stream = renderToPipeableStream(page, {
      onAllReady() { stream.pipe(output); },
      onError(error) { reject(error); },
    });
  });
}

const planNames = [
  "Starter", "Plus", "All Access", "Lifetime Starter", "Lifetime Plus", "Lifetime All Access",
];

describe("pricing coming-soon surface", () => {
  it("shows all six planned options without offering a purchase or signup", () => {
    const markup = renderAt(createElement(Pricing));
    expect(markup).toContain("Pricing — Coming Soon");
    expect(markup).toContain("No checkout or waitlist signup is available");
    for (const name of planNames) expect(markup).toContain(`Coming soon — ${name}`);
    expect(markup.match(/role="status"/g)).toHaveLength(6);
    expect(markup).not.toContain("Get Starter");
    expect(markup).not.toContain("Lock In");
    expect(markup).not.toContain("Most Popular");
    expect(markup).not.toContain("<form");
    expect(markup).not.toContain("href=\"http");
    expect(markup).not.toContain("You have been added");
  });

  it.each(planNames)("acknowledges a click on %s without claiming a saved signup", (planName) => {
    let selectedPlan: string | null = null;
    const onSelect = vi.fn((name: string) => { selectedPlan = name; });
    const props = { planName, selectedPlan, onSelect, className: "plan-action" };
    const initial = PricingPlanAction(props);
    const initialMarkup = renderToStaticMarkup(initial);
    expect(initialMarkup).not.toContain("No purchase was made");

    // Invoke the real click handler returned by the action component, then
    // render its resulting controlled state just as Pricing's setter does.
    const button = initial.props.children[0] as ReactElement<{ onClick: () => void }>;
    button.props.onClick();
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(planName);
    expect(selectedPlan).toBe(planName);
    const acknowledged = renderToStaticMarkup(createElement(PricingPlanAction, {
      ...props, selectedPlan,
    }));
    expect(acknowledged).toContain(`${planName} is coming soon.`);
    expect(acknowledged).toContain("No purchase was made, and you have not been added to a waitlist.");
    expect(acknowledged).toContain('aria-live="polite"');
    expect(acknowledged).not.toContain("href=");
    expect(acknowledged).not.toContain("<form");
  });

  it("only acknowledges the currently selected plan", () => {
    const onSelect = vi.fn();
    const markup = renderToStaticMarkup(createElement("div", null,
      ...["Starter", "Lifetime Plus"].map(planName => createElement(PricingPlanAction, {
        key: planName, planName, selectedPlan: "Lifetime Plus", onSelect, className: "",
      })),
    ));
    expect(markup).toContain("Lifetime Plus is coming soon.");
    expect(markup).not.toContain("Starter is coming soon.");
    expect(markup.match(/No purchase was made/g)).toHaveLength(1);
    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe("actual Wouter development/production routes", () => {
  async function routeAt(path: string, development: boolean) {
    vi.resetModules();
    vi.stubEnv("DEV", development);
    vi.stubEnv("PROD", !development);
    // Reload Wouter alongside App so both use the same Router context after
    // resetModules. This is the real Switch, with no route-selection mock.
    const [{ Router }, { Router: OuterRouter }] = await Promise.all([
      import("../client/src/App"), import("wouter"),
    ]);
    return renderResolved(createElement(OuterRouter, { ssrPath: path }, createElement(Router)));
  }

  it.each(["/test/mocap-preview", "/test/mocap-preview/jump-shot"])(
    "resolves %s in development without shadowing other routes", async path => {
      const markup = await routeAt(path, true);
      expect(markup).toContain("Development mocap diagnostic");
      expect(markup).not.toContain("Page Not Found");
      // Vitest caches mock factories across resetModules; rendering is the
      // stable assertion that the lazy module was resolved for this route.
      expect(diagnostics.renders).toBe(1);
    },
  );

  it.each([
    "/test", "/test/mocap-preview", "/test/mocap-preview/jump-shot",
    "/test/other", "/test/mocap-preview/jump-shot/extra",
  ])("returns NotFound for %s in production without loading diagnostics", async path => {
    const markup = await routeAt(path, false);
    expect(markup).toContain("Page Not Found");
    expect(markup).not.toContain("Development mocap diagnostic");
    expect(markup).not.toContain("Loading development preview");
    expect(diagnostics.moduleLoads).toBe(0);
    expect(diagnostics.renders).toBe(0);
  });

  it.each([true, false])("does not let the diagnostic gate swallow home in DEV=%s", async development => {
    expect(await routeAt("/", development)).toContain("Home route");
    expect(diagnostics.moduleLoads).toBe(0);
    expect(diagnostics.renders).toBe(0);
  });

  it("keeps unknown diagnostic routes as NotFound in development", async () => {
    expect(await routeAt("/test/other", true)).toContain("Page Not Found");
    expect(diagnostics.moduleLoads).toBe(0);
  });

  it("includes the diagnostic module only in the development bundle graph", async () => {
    for (const development of [false, true]) {
      const result = await build({
        entryPoints: ["client/src/App.tsx"],
        bundle: true,
        write: false,
        metafile: true,
        platform: "browser",
        packages: "external",
        jsx: "automatic",
        define: {
          "import.meta.env.DEV": JSON.stringify(development),
          "import.meta.env.PROD": JSON.stringify(!development),
        },
        logLevel: "silent",
      });
      expect(Object.keys(result.metafile!.inputs).includes("client/src/pages/MocapPreview.tsx"))
        .toBe(development);
    }
  });
});

describe("selection pages do not advertise an inert Tweak action", () => {
  const category = categoriesData[0];
  const subcategory = category.subcategories[0];

  it.each([
    ["categories", Categories, "/categories", "Select Category"],
    ["subcategories", Subcategories, `/subcategories/${category.id}`, category.name],
    ["motions", Motions, `/motions/${category.id}/${subcategory.id}`, subcategory.name],
  ] as const)("renders %s without Tweak", (_name, Page, path, title) => {
    // Render through Route to provide real Wouter params to selection pages.
    return import("wouter").then(({ Router, Route }) => {
      const routePath = Page === Categories ? "/categories"
        : Page === Subcategories ? "/subcategories/:categoryId"
        : "/motions/:categoryId/:subcategoryId";
      const markup = renderToStaticMarkup(createElement(Router, { ssrPath: path },
        createElement(Route, { path: routePath, component: Page }),
      ));
      expect(markup).toContain(title);
      expect(markup).not.toContain("Tweak");
    });
  });
});
