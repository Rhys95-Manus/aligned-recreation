import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import NotFound from "@/pages/NotFound";
import { Route, Switch } from "wouter";
import { lazy, Suspense } from "react";
import ErrorBoundary from "./components/ErrorBoundary";
import { ThemeProvider } from "./contexts/ThemeContext";
import { AudioProvider } from "./contexts/AudioContext";
import Home from "./pages/Home";
import Categories from "./pages/Categories";
import Subcategories from "./pages/Subcategories";
import Motions from "./pages/Motions";
import Analysis from "./pages/Analysis";
import Pricing from "./pages/Pricing";
import SessionHistory from "./pages/SessionHistory";
import Community from "./pages/Community";
import AudioSettings from "./pages/AudioSettings";
import TermsOfService from "./pages/TermsOfService";
import PrivacyPolicy from "./pages/PrivacyPolicy";
import ReferenceReplay from "./pages/ReferenceReplay";

// Vite removes this import entirely from production builds, not just its routes.
const MocapPreview = import.meta.env.DEV
  ? lazy(() => import("./pages/MocapPreview"))
  : null;

function DevelopmentMocapPreview() {
  if (!MocapPreview) return <NotFound />;

  return (
    <Suspense fallback={<p role="status">Loading development preview…</p>}>
      <MocapPreview />
    </Suspense>
  );
}

export function Router() {
  return (
    <Switch>
      <Route path={"/"} component={Home} />
      <Route path={"/categories"} component={Categories} />
      <Route path={"/subcategories/:categoryId"} component={Subcategories} />
      <Route path={"/motions/:categoryId/:subcategoryId"} component={Motions} />
      <Route path={"/analysis/:categoryId/:subcategoryId/:motionId"}>
        {params => <Analysis key={`${params.categoryId}/${params.subcategoryId}/${params.motionId}`} />}
      </Route>
      <Route path={"/replay/:categoryId/:subcategoryId/:motionId"} component={ReferenceReplay} />
      <Route path={"/pricing"} component={Pricing} />
      <Route path={"/history"} component={SessionHistory} />
      <Route path={"/community"} component={Community} />
      <Route path={"/settings/audio"} component={AudioSettings} />
      <Route path={"/terms"} component={TermsOfService} />
      <Route path={"/privacy"} component={PrivacyPolicy} />
      {/* Keep these as direct Switch children so Wouter matches their paths. */}
      {import.meta.env.DEV && (
        <Route path={"/test/mocap-preview/:motionId"} component={DevelopmentMocapPreview} />
      )}
      {import.meta.env.DEV && (
        <Route path={"/test/mocap-preview"} component={DevelopmentMocapPreview} />
      )}

      <Route path={"/404"} component={NotFound} />
      <Route component={NotFound} />
    </Switch>
  );
}

function App() {
  return (
    <ErrorBoundary>
      <ThemeProvider
        defaultTheme="light"
        // switchable
      >
        <AudioProvider>
          <TooltipProvider>
            <Toaster />
            <Router />
          </TooltipProvider>
        </AudioProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
}

export default App;
