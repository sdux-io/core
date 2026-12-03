/**
 * Maps component types to whatever a portal uses to render them (a function,
 * a React component, a custom element name...). The core never calls the
 * entries; it only needs the list of types to advertise to extensions.
 */
export class ComponentRegistry<T> {
  private readonly entries = new Map<string, T>();
  private fallbackEntry: T | undefined;

  register(type: string, component: T): this {
    this.entries.set(type, component);
    return this;
  }

  registerAll(components: Record<string, T>): this {
    for (const [type, component] of Object.entries(components)) this.register(type, component);
    return this;
  }

  /** Used for types the portal does not know, so an unknown node degrades instead of breaking the page. */
  fallback(component: T): this {
    this.fallbackEntry = component;
    return this;
  }

  has(type: string): boolean {
    return this.entries.has(type);
  }

  resolve(type: string): T | undefined {
    return this.entries.get(type) ?? this.fallbackEntry;
  }

  types(): string[] {
    return [...this.entries.keys()];
  }
}

export function createComponentRegistry<T>(components?: Record<string, T>): ComponentRegistry<T> {
  const registry = new ComponentRegistry<T>();
  if (components) registry.registerAll(components);
  return registry;
}
