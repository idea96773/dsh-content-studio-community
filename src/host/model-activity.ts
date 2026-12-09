/** Observations last for this host process. Resetting configuration retires in-flight callbacks. */
export type CallState = 'verified' | 'error';

export class ModelActivity {
  private results = new Map<string, CallState>();

  begin(key: string): (state: CallState) => void {
    const current = this.results;
    return state => { current.set(key, state); };
  }

  read(key: string): CallState | undefined {
    return this.results.get(key);
  }

  reset(): void {
    this.results = new Map();
  }
}
