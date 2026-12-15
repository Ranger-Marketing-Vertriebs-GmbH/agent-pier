// Marks a notice a mod sent, or that announces a mod: it never passes through the mods'
// `notification.beforeSend` filter, so a mod can neither hide AgentPier's approval
// request nor reshape another mod's notice. A symbol: no JSON a mod sends can carry it,
// and it is never part of the event that reaches a device.
export const modOrigin = Symbol("agentpier.mod-origin");
