// A symbol no JSON a mod or an emitter sends can carry. It is never part of the payload
// that reaches a device (`pushEvent` builds a fresh object, `pushMessage` sends known
// fields only).

// Marks a notice a mod sent, or that announces a mod. Such a notice never passes through
// the mods' `notification.beforeSend` filter, so a mod can neither hide AgentPier's
// approval request nor reshape another mod's notice. (Of the notices AgentPier sends
// itself, only the kinds in `modFilterableKinds` (push-preferences.js) are filtered.)
export const modOrigin = Symbol("agentpier.mod-origin");
