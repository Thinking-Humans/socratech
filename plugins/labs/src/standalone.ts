import { LabInstance } from "./main.ts";

/**
 * Standalone page entry (notebook visuals): draws the scene embedded in
 * <script id="lab-scene" type="application/json"> with the same renderer
 * the chat uses, paused on step 1.
 */
const source = document.getElementById("lab-scene")?.textContent ?? "null";
const lab = new LabInstance(document, false);
document.getElementById("lab-root")?.append(lab.root);
lab.update({ toolName: "lab", toolCallId: "standalone", input: JSON.parse(source), state: "output-available", signal: new AbortController().signal } as never);
