// foliate-js (MIT, https://github.com/johnfactotum/foliate-js) ships plain ES modules without types.
declare module 'foliate-js/view.js' {
  export const makeBook: (file: File | Blob | string) => Promise<any>;
  export class View extends HTMLElement {
    [key: string]: any;
  }
}
declare module 'foliate-js/overlayer.js' {
  export const Overlayer: any;
}
