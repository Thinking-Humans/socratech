# Labs

Prebuilt visual labs the teacher drives with short scene scripts instead of generating HTML per lesson.

The teacher calls the `lab` tool with a scene: a math window, optional sliders, and 1–24 steps.
Each step has a caption (`say`), an optional TeX `formula`, and ops that add objects to the stage.
The backend validates the scene and returns every problem at once, so the teacher fixes it in the same turn.
The frontend renders it from the tool input while it streams. Playback starts at step 1 and runs at reading pace.

No model calls, background jobs or generated markup. Labs is off by default; enable it under Settings → Core plugins.

## Engines

- `canvas`: 2D math stage. Ops: `point`, `segment`, `line`, `vector`, `polygon`, `square_on`, `circle`, `angle`,
  `right_angle`, `fn`, `label`, `highlight` (this step only), `remove`. Coordinates are numbers or safe expressions over
  slider params (no `eval`).

## Develop

```
npm run sdk && npm install
npm run typecheck && npm test
npm run build
```
