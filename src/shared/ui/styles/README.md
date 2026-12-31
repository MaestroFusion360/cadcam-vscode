# CAD/CAM WebView styles

All first-party WebView CSS is kept here. UI-specific behavior, rendering,
and document state remain in their corresponding TypeScript modules.

- `base/`: design metrics, theme tokens, native form reset and shared page foundation.
- `components/`: reusable native controls, checkboxes, select variants, editor
  controls and library components.
- `layouts/`: layouts and CAD/CAM view-specific styling.
- `profiles/`: CSS entry points used by the build for Preview, Drawing Editor,
  Scene Editor, Tool Library and Materials & Cutting Data (plus the optional CAM panel).

The HTML root specifies `data-ui-profile="recipe" | "preview" | "library"`.
Drawing and Scene are distinguished by the existing `data-editor` attribute.
The shared controls use zero-specificity profile qualifiers to preserve the
original cascade and theme behavior. Existing compact and standard control
sizes are intentionally retained. The profile entry points define cascade order;
do not import CSS from another feature's source directory.

All profile stylesheets are bundled by `scripts/prepare-preview.cjs`. Recipe
editor styles are emitted next to the recipe editor JavaScript, and Preview/CAM
and library styles are emitted with the revisioned Preview resources.
