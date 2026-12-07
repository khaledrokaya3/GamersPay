import { EnvConfig, parseEnv } from './env';

export class EnvService {
  readonly config: EnvConfig;

  constructor() {
    this.config = parseEnv(process.env);
  }
}
