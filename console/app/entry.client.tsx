import { startTransition, StrictMode } from "react";
import { hydrateRoot } from "react-dom/client";
import { HydratedRouter } from "react-router/dom";
import { fetchRouterData } from "./lib/auth/session-error";
import {
  clientPerformanceInstrumentation,
  initializeClientPerformance,
} from "./performance/page-performance";

initializeClientPerformance();

startTransition(() => {
  hydrateRoot(
    document,
    <StrictMode>
      <HydratedRouter
        instrumentations={[clientPerformanceInstrumentation]}
        unstable_fetch={fetchRouterData}
      />
    </StrictMode>,
  );
});
