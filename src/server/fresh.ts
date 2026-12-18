import { createApp } from './app'

// Separate entry point, deliberately absent from the existing deployment configurations.
// An absent control row pauses v2; no request or environment flag can enable v1 here.
export default createApp({}, true)
