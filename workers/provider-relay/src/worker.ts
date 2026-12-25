import { createProviderRelay, type ProviderRelayEnv } from "./relay.js";

export default createProviderRelay() satisfies ExportedHandler<ProviderRelayEnv>;
