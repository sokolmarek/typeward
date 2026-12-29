import type { Component } from "solid-js";
import { PAGE_SIZES, nearestPageSize, stepInterfaceSize } from "~/lib/interface-size";
import { setUiScale, uiScale } from "~/stores/settings-store";
import { Stepper } from "./Stepper";

/** The sizes a tablet draws the page at. A slider would offer some in between. */
export const InterfaceSizeStepper: Component<{ label: string }> = (props) => {
  const size = () => nearestPageSize(uiScale());
  return (
    <Stepper
      label={props.label}
      value={`${size()}\u00a0%`}
      atMin={size() === PAGE_SIZES[0]}
      atMax={size() === PAGE_SIZES.at(-1)}
      onStep={(d) => setUiScale(stepInterfaceSize(uiScale(), d))}
    />
  );
};
