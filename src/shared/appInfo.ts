import { author, build, description, version } from '../../package.json'

// Embedded at build time so desktop and Web show the same release metadata.
export const appInfo = { name: build.productName, version, author, description }
