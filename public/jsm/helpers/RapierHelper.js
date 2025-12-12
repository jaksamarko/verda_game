import { LineSegments, LineBasicMaterial, BufferAttribute } from 'three';

/**
 * Displays Rapier colliders in outline.
 */
class RapierHelper extends LineSegments {
  constructor( world ) {
    super();
    this.world = world;
    this.material = new LineBasicMaterial( { vertexColors: true } );
    this.frustumCulled = false;
  }

  update() {
    const { vertices, colors } = this.world.debugRender();
    this.geometry.deleteAttribute( 'position' );
    this.geometry.deleteAttribute( 'color' );
    this.geometry.setAttribute( 'position', new BufferAttribute( vertices, 3 ) );
    this.geometry.setAttribute( 'color', new BufferAttribute( colors, 4 ) );
  }

  dispose() {
    this.geometry.dispose();
    this.material.dispose();
  }
}

export { RapierHelper };
