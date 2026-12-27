import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import NotFound from "@/pages/NotFound";
import { Route, Switch } from "wouter";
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
import MocapPreview from "./pages/MocapPreview";
import ReferenceReplay from "./pages/ReferenceReplay";

function Router() {
  // make sure to consider if you need authentication for certain routes
  return (
    <Switch>
      <Route path={"/"} component={Home} />
      <Route path={"/categories"} component={Categories} />
      <Route path={"/subcategories/:categoryId"} component={Subcategories} />
      <Route path={"/motions/:categoryId/:subcategoryId"} component={Motions} />
      <Route path={"/analysis/:categoryId/:subcategoryId/:motionId"} component={Analysis} />
      <Route path={"/replay/:categoryId/:subcategoryId/:motionId"} component={ReferenceReplay} />
      <Route path={"/pricing"} component={Pricing} />
      <Route path={"/history"} component={SessionHistory} />
      <Route path={"/community"} component={Community} />
      <Route path={"/settings/audio"} component={AudioSettings} />
      <Route path={"/terms"} component={TermsOfService} />
      <Route path={"/privacy"} component={PrivacyPolicy} />
      <Route path={"/test/mocap-preview/:motionId"} component={MocapPreview} />
      <Route path={"/test/mocap-preview"} component={MocapPreview} />
  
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
