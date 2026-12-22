import { displayKey, shortcutActions, type Shortcut, type FocusPreferences } from '../../shared/focus/preferences'

interface ShortcutRegistry {
  register(key: string, listener: () => void): boolean
  unregister(key: string): void
}

type Keys = FocusPreferences['keys']

// Keep ownership per accelerator, including when two actions swap keys.
export class FocusShortcuts {
  private held = new Map<string, Shortcut>()

  constructor(private readonly registry: ShortcutRegistry, private readonly invoke: (action: Shortcut) => void) {}

  private claim(key: string, action: Shortcut): boolean {
    try {
      if (!this.registry.register(key, () => {
        const current = this.held.get(key)
        if (current) this.invoke(current)
      })) return false
      this.held.set(key, action)
      return true
    } catch { return false }
  }

  private release(key: string): void {
    this.registry.unregister(key)
    this.held.delete(key)
  }

  clear(): void { for (const key of this.held.keys()) this.release(key) }

  conflicts(keys: Keys): string[] {
    return shortcutActions.filter(action => !this.held.has(keys[action])).map(action => displayKey(keys[action]))
  }

  // At launch, one collision must not disable the other two bindings. During
  // edits acquire new keys first, then persist, then drop obsolete keys.
  apply(keys: Keys, persist?: () => void, previous?: Keys): void {
    const acquired: string[] = []
    try {
      for (const action of shortcutActions) {
        const key = keys[action]
        if (this.held.has(key)) continue
        if (this.claim(key, action)) acquired.push(key)
        else if (persist && previous?.[action] !== key) throw new Error(displayKey(key) + ' 已被占用或不受支持，请更换组合键。')
      }
      persist?.()
    } catch (error) {
      for (const key of acquired) this.release(key)
      throw error
    }
    for (const key of this.held.keys()) {
      const action = shortcutActions.find(item => keys[item] === key)
      if (action) this.held.set(key, action)
      else this.release(key)
    }
  }
}
