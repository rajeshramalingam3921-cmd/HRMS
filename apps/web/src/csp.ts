import { config } from 'zod';

// The Content Security Policy forbids eval. Zod would otherwise probe for it with `Function('')`
// (caught, but reported as a policy violation); jitless mode skips the probe and the generated code.
config({ jitless: true });
