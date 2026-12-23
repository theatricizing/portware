export type Mode = 'auto' | 'saver' | 'speed';
export interface Options {
  /** How requests are grouped. Default 'auto'. */
  mode?: Mode;
  /** Called when a site wants a new tab. */
  onopen?: ((url: string) => void) | null;
}
export interface Tab extends EventTarget {
  readonly frame: HTMLIFrameElement;
  readonly url: string;
  readonly title: string;
  readonly icon: string;
  readonly loading: boolean;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  go(address: string): void;
  reload(): void;
  back(): void;
  forward(): void;
  /** Removes the frame from the page. */
  close(): void;
}
export interface Portware {
  readonly options: Required<Options>;
  readonly tabs: Tab[];
  open(frame: HTMLIFrameElement, address?: string): Tab;
  set(changes: Options): Promise<void>;
  clear(what?: { data?: boolean; files?: boolean }): Promise<void>;
}
export function createPortware(options?: Options): Promise<Portware>;
export function toAddress(text: string): string;
