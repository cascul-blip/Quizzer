/** why: while a hold runs, change broadcasts from any part are held back and sent once at its end. */
export class BroadcastHold {
  private held = false;

  constructor(private readonly broadcast: () => void) {}

  readonly changed = (): void => {
    if (!this.held) this.broadcast();
  };

  once(run: () => void): void {
    const outer = this.held;
    this.held = true;
    try {
      run();
    } finally {
      this.held = outer;
    }
    this.changed();
  }
}
