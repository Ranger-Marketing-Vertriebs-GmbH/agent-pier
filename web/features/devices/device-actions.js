// The page action that opens "New device" (web/app/page-action.js): requested by the
// ⌘K action, taken by DevicesPage.jsx.
export const deviceCreateAction = "device-create";
// The page actions of the Computers group (bridges/BridgesSection.jsx): "Pair a
// computer" opens its dialog, "Add phone" the dialog of the first phone a computer
// found that can be added.
export const bridgePairAction = "device-bridge-pair";
export const phoneAddAction = "device-phone-add";
// The iOS Simulators of a paired Mac (bridges/BridgesSection.jsx): "Add simulator"
// opens the dialog of the first simulator a Mac found that can be added, "New
// simulator" the create dialog, and "Simulator apps" brings the Computers
// group into view, where each Mac names the command that turns them off or on.
export const simulatorAddAction = "device-simulator-add";
export const simulatorCreateAction = "device-simulator-create";
export const simulatorAppsAction = "device-simulator-apps";
