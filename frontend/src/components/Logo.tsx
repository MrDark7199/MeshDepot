/**
 * The MeshDepot mark: a nozzle finishes a cube of print layers, and the cube
 * already sits in the depot that keeps it.
 *
 * Drawn inline so that its colours can follow the theme. Three classes, each
 * with a variable of the same name, decide them: logo-cradle, logo-cube and
 * logo-nozzle (shell.css, tokens.css). Light and shade are white and black on
 * top, so they need no colours of their own. The same drawing with fixed
 * colours is docs/images/logo.svg; public/icon.svg is a simpler one for the
 * size of a browser tab.
 */
export function LogoMark(props: { size?: number }) {
  return (
    <svg class="md-logo-mark" width={props.size ?? 30} height={props.size ?? 30} viewBox="16 17 224 224" aria-hidden="true">
      <path class="logo-cube" d="M159.45 77.38A5 5 0 0 1 165.95 76.05L181.99 85.31A5 5 0 0 1 181.99 93.97L130.5 123.7A5 5 0 0 1 125.5 123.7L74.01 93.97A5 5 0 0 1 74.01 85.31L90.05 76.05A5 5 0 0 1 96.55 77.38L106 89.98A5 5 0 0 1 107 92.98L107 95.56A4.08 4.08 0 0 0 111.08 99.64L144.92 99.64A4.08 4.08 0 0 0 149 95.56L149 92.98A5 5 0 0 1 150 89.98Z" />
      <path fill="#fff" opacity="0.5" d="M159.45 77.38A5 5 0 0 1 165.95 76.05L181.99 85.31A5 5 0 0 1 181.99 93.97L130.5 123.7A5 5 0 0 1 125.5 123.7L74.01 93.97A5 5 0 0 1 74.01 85.31L90.05 76.05A5 5 0 0 1 96.55 77.38L106 89.98A5 5 0 0 1 107 92.98L107 95.56A4.08 4.08 0 0 0 111.08 99.64L144.92 99.64A4.08 4.08 0 0 0 149 95.56L149 92.98A5 5 0 0 1 150 89.98Z" />
      <path class="logo-cube" d="M66.51 108.04A6 6 0 0 1 75.51 102.84L125 131.41A6 6 0 0 0 131 131.41L180.49 102.84A6 6 0 0 1 189.49 108.04L189.49 117.18A6 6 0 0 1 186.49 122.38L131 154.41A6 6 0 0 1 125 154.41L69.51 122.38A6 6 0 0 1 66.51 117.18Z" />
      <path opacity="0.22" d="M128 133.14L180.49 102.84A6 6 0 0 1 189.49 108.04L189.49 117.18A6 6 0 0 1 186.49 122.38L128 156.14Z" />
      <path class="logo-cube" d="M66.51 139.04A6 6 0 0 1 75.51 133.84L125 162.41A6 6 0 0 0 131 162.41L180.49 133.84A6 6 0 0 1 189.49 139.04L189.49 148.18A6 6 0 0 1 186.49 153.38L131 185.41A6 6 0 0 1 125 185.41L69.51 153.38A6 6 0 0 1 66.51 148.18Z" />
      <path opacity="0.22" d="M128 164.14L180.49 133.84A6 6 0 0 1 189.49 139.04L189.49 148.18A6 6 0 0 1 186.49 153.38L128 187.14Z" />
      <path class="logo-nozzle" d="M94 27.64A5 5 0 0 1 99 22.64L157 22.64A5 5 0 0 1 162 27.64L162 56.23A4.41 4.41 0 0 1 157.59 60.64L153 60.64L138.71 84.46A5 5 0 0 0 138 87.03L138 88.7A2.94 2.94 0 0 1 135.06 91.64L120.94 91.64A2.94 2.94 0 0 1 118 88.7L118 87.03A5 5 0 0 0 117.29 84.46L103 60.64L98.41 60.64A4.41 4.41 0 0 1 94 56.23Z" />
      <path opacity="0.25" d="M128 22.64L157 22.64A5 5 0 0 1 162 27.64L162 56.23A4.41 4.41 0 0 1 157.59 60.64L153 60.64L138.71 84.46A5 5 0 0 0 138 87.03L138 88.7A2.94 2.94 0 0 1 135.06 91.64L128 91.64Z" />
      <path class="logo-cradle" d="M125.5 199.56A5 5 0 0 0 130.5 199.56L198.99 160.02A5 5 0 0 0 201.49 155.69L201.49 115.46A5 5 0 0 1 203.99 111.13L226.99 97.85A5 5 0 0 1 234.49 102.18L234.49 172.63A5 5 0 0 1 231.99 176.96L130.5 235.56A5 5 0 0 1 125.5 235.56L24.01 176.96A5 5 0 0 1 21.51 172.63L21.51 102.18A5 5 0 0 1 29.01 97.85L52.01 111.13A5 5 0 0 1 54.51 115.46L54.51 155.69A5 5 0 0 0 57.01 160.02Z" />
      <path opacity="0.28" d="M128 200.23A5 5 0 0 0 130.5 199.56L198.99 160.02A5 5 0 0 0 201.49 155.69L201.49 115.46A5 5 0 0 1 203.99 111.13L226.99 97.85A5 5 0 0 1 234.49 102.18L234.49 172.63A5 5 0 0 1 231.99 176.96L130.5 235.56A5 5 0 0 1 128 236.23L128 221Z" />
    </svg>
  )
}

/** Mark and name. The name is text, so it takes the font of the theme. */
export function Logo(props: { size?: number }) {
  return (
    <span class="md-logo">
      <LogoMark size={props.size} />
      <span>Mesh<b>Depot</b></span>
    </span>
  )
}
