import { createRoot } from "react-dom/client";
import { syncTheme } from "./orca";
import { StagedSidebar } from "./panel/staged-shell";

syncTheme();
createRoot(document.getElementById("root")!).render(<StagedSidebar />);
