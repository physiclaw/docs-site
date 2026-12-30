export const BOARDS = /** @type {const} */ (['PCW-MC-01', 'PCW-MC-R5']);
export const PCB_PATH = 'hardware/pcb';
export const HOLDER_FILE = 'mc_pcb_holder_x2.step';
export const HOLDER_PATH = `${PCB_PATH}/holder/${HOLDER_FILE}`;

/** Shared names for the release extractor and the links in the PCB chapter.
 * @param {string} board
 */
export function boardFiles(board) {
  const prefix = 'PHYSICLAW-' + board;
  return {
    base: PCB_PATH + '/' + board.toLowerCase(),
    bundle: board + '.zip',
    kit: board + '-JLC.zip',
    jlc: {
      gerbers: prefix + '-Gerbers.zip',
      bom: prefix + '-BOM.csv',
      cpl: prefix + '-CPL-mm.csv',
      panel: prefix + '-panel.jpg',
    },
  };
}

/** @param {string[]} paths @param {string} slug */
export function boardPhotos(paths, slug) {
  const prefix = `/src/assets/pcb-gallery/${slug}/`;
  return paths
    .filter((path) => path.startsWith(prefix))
    .map((path) => {
      const name = path.slice(prefix.length, -4);
      const side = name.toLowerCase();
      const rank = side === 'top' ? 0 : side === 'bottom' ? 1 : 2;
      return { path, name, rank };
    })
    .sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name, 'en'));
}
