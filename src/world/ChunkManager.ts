import * as THREE from 'three';
import { createSeededRng } from '../core/MathUtils';
import { ProceduralTextureSet } from '../core/ProceduralTextures';
import { type SubMeshPart } from '../core/AssetLoader';
import { createGrassMaterial } from '../shaders/grassShader';
import {
  ATMOSPHERE_GRADE_UNIFORMS,
  LINEAR_GRADE_FUNC_GLSL,
  applyHeightFogAndGrade,
} from '../shaders/atmosphereGrade';
import {
  FOG_COLOR,
  FOG_DENSITY,
  FOG_DENSITY_PERFORMANCE,
  SUN_DIRECTION,
  type GraphicsQuality,
} from '../core/Engine';
import { freezeStaticObject } from '../core/GeometryMerge';
import { smoothstep } from '../core/MathUtils';
import {
  getBiomeAt,
  getBiomeWeights,
  getTerrainHeight,
  getTerrainSlope,
  getTrailFactor,
  FROSTPEAK_X,
  FROSTPEAK_Z,
  LANDMARK_X,
  LANDMARK_Z,
  SPAWN_X,
  SPAWN_Z,
  SUNSTONE_X,
  SUNSTONE_Z,
  WATER_LEVEL,
  sampleTerrainColor,
} from './TerrainNoise';
import {
  createBoulderGeometry,
  createBushGeometry,
  createGrassTuftGeometry,
  createRuinGeometry,
  createTreeCanopyGeometry,
  createTreeTrunkGeometry,
  createWildflowerGeometry,
} from './PropGeometries';

export const CHUNK_SIZE = 64;
export const CHUNK_GRID_RADIUS = 2; // 5x5 = 25 active chunks
const MAX_ACTIVE_CHUNKS = (CHUNK_GRID_RADIUS * 2 + 1) ** 2; // 25
const TERRAIN_SEGMENTS = 24;

// Per-chunk instance caps (global pool size = cap * 25 chunks)
const MAX_PINE_PER_CHUNK = 4;
const MAX_OAK_PER_CHUNK = 3;
const MAX_SNOW_PINE_PER_CHUNK = 6;
const MAX_BOULDER_PER_CHUNK = 5;
const MAX_DESERT_ROCK_PER_CHUNK = 5;
const MAX_ICE_ROCK_PER_CHUNK = 5;
const MAX_BUSH_PER_CHUNK = 5;
const MAX_CACTUS_PER_CHUNK = 5;
const MAX_RUIN_PER_CHUNK = 2;
const MAX_ARCH_PER_CHUNK = 1;
const MAX_GRASS_PER_CHUNK = 460;
const MAX_FLOWERS_PER_CHUNK = 64;

const FLOWER_CULL_DIST_SQ = 38 * 38;

export type SculptedPoolKind =
  | 'tree'
  | 'oak'
  | 'snow_pine'
  | 'boulder'
  | 'desert_rock'
  | 'ice_rock'
  | 'bush'
  | 'cactus'
  | 'ruin'
  | 'ruin_arch';

const BUCKET_MAX_DIST_SQ: Record<SculptedPoolKind, number> = {
  tree: 108 * 108,
  oak: 108 * 108,
  snow_pine: 108 * 108,
  boulder: 94 * 94,
  desert_rock: 96 * 96,
  ice_rock: 94 * 94,
  bush: 68 * 68,
  cactus: 72 * 72,
  ruin: 82 * 82,
  ruin_arch: 104 * 104,
};

export interface CircleCollider {
  x: number;
  z: number;
  radius: number;
  topY?: number;
  climbable?: boolean;
}

export interface ClimbHitInfo {
  wallX: number;
  wallZ: number;
  normalX: number;
  normalZ: number;
  topY: number;
}

interface ActiveChunk {
  key: string;
  cx: number;
  cz: number;
  centerX: number;
  centerZ: number;
  boundingSphere: THREE.Sphere;
  slot: number;
  mesh: THREE.Mesh;
  colliders: CircleCollider[];
  counts: Record<SculptedPoolKind, number>;
  grassCount: number;
  flowerCount: number;
}

interface PendingCoord {
  key: string;
  cx: number;
  cz: number;
  distSq: number;
}

interface PoolBucket {
  capPerChunk: number;
  meshes: THREE.InstancedMesh[];
  matrices: THREE.Matrix4[];
  activeTotal: number;
}

function createLambertEquivalent(mat: THREE.Material): THREE.Material {
  if (!(mat instanceof THREE.MeshStandardMaterial)) return mat;
  return new THREE.MeshLambertMaterial({
    color: mat.color.clone(),
    map: mat.map,
    vertexColors: mat.vertexColors,
    flatShading: mat.flatShading,
    side: mat.side,
    transparent: mat.transparent,
    opacity: mat.opacity,
    alphaTest: mat.alphaTest,
    depthWrite: mat.depthWrite,
    emissive: mat.emissive.clone(),
    emissiveIntensity: mat.emissiveIntensity,
  });
}

const POOL_KINDS: readonly SculptedPoolKind[] = [
  'tree',
  'oak',
  'snow_pine',
  'boulder',
  'desert_rock',
  'ice_rock',
  'bush',
  'cactus',
  'ruin',
  'ruin_arch',
];

/**
 * Streams 64×64-unit terrain chunks in a 5×5 grid around the player.
 * - Renders distinct biome-specific foliage & rock props via `THREE.InstancedMesh`
 *   with `matrixAutoUpdate = false`, solid circle colliders, and frustum + fog-distance
 *   compacted instance counts so offscreen/distant props submit 0 triangles & 0 draw calls.
 * - Hot-swaps procedural fallbacks for bundled CC0 `.glb` submeshes seamlessly.
 */
export class ChunkManager {
  private readonly scene: THREE.Object3D;
  private readonly terrainMaterialStandard: THREE.MeshStandardMaterial;
  private readonly terrainMaterialLambert: THREE.MeshLambertMaterial;
  private readonly terrainCombinedGeom: THREE.BufferGeometry;
  private readonly terrainMergedMesh: THREE.Mesh;
  private readonly terrainVertsPerChunk: number;
  private readonly terrainPosArr: Float32Array;
  private readonly terrainNormArr: Float32Array;
  private readonly terrainColArr: Float32Array;
  private readonly terrainWeightArr: Float32Array;
  private readonly terrainPosAttr: THREE.BufferAttribute;
  private readonly terrainNormAttr: THREE.BufferAttribute;
  private readonly terrainColAttr: THREE.BufferAttribute;
  private readonly terrainWeightAttr: THREE.BufferAttribute;
  private readonly biomeWeightsScratch = { emerald: 1, sunstone: 0, frostpeak: 0 };
  private useLightweightMaterials = false;
  private treeCastShadows = false;
  private readonly poolMaterialPairs = new Map<
    THREE.InstancedMesh,
    { standard: THREE.Material; lambert: THREE.Material }
  >();

  private readonly activeChunks = new Map<string, ActiveChunk>();
  private readonly freeSlots: number[] = [];
  private readonly geometryPool: THREE.BufferGeometry[] = [];
  private readonly pendingQueue: PendingCoord[] = [];
  private readonly desiredKeys = new Set<string>();
  private extraClearZones: CircleCollider[] = [];

  private readonly buckets: Record<SculptedPoolKind, PoolBucket>;
  private readonly grass: THREE.InstancedMesh;
  private readonly grassMatrices: THREE.Matrix4[] = [];
  private readonly grassColors: THREE.Color[] = [];
  private readonly wildflowers: THREE.InstancedMesh;
  private readonly flowerMatrices: THREE.Matrix4[] = [];
  private readonly flowerColors: THREE.Color[] = [];
  private readonly cobblestones: THREE.InstancedMesh;

  private readonly grassUniforms: ReturnType<typeof createGrassMaterial>['uniforms'];
  private grassDensityCap = 140;
  private grassDrawDist = 46;
  private flowerDensityCap = 12;

  // Pre-allocated scratch objects (zero per-frame allocations)
  private readonly dummyObj = new THREE.Object3D();
  private readonly zeroMatrix = new THREE.Matrix4().makeScale(0, 0, 0);
  private readonly scratchColor = new THREE.Color();
  private readonly whiteColor = new THREE.Color(0xffffff);
  private readonly frustum = new THREE.Frustum();
  private readonly projScreenMatrix = new THREE.Matrix4();
  private readonly lastCullPos = new THREE.Vector3(Infinity, Infinity, Infinity);
  private readonly lastCullDir = new THREE.Vector3(0, 0, -1);
  private readonly tmpCamDir = new THREE.Vector3();
  private readonly bucketWriteCounts: Record<SculptedPoolKind, number> = {
    tree: 0,
    oak: 0,
    snow_pine: 0,
    boulder: 0,
    desert_rock: 0,
    ice_rock: 0,
    bush: 0,
    cactus: 0,
    ruin: 0,
    ruin_arch: 0,
  };
  private cullDirty = true;
  private cullFrameCounter = 0;

  private readonly grassPalette = [
    new THREE.Color(0x52963d),
    new THREE.Color(0x63ab42),
    new THREE.Color(0x78b847),
    new THREE.Color(0x8ec24a),
    new THREE.Color(0xa6cb4e),
    new THREE.Color(0x4b8a42),
    new THREE.Color(0x7fb452),
  ];
  private readonly flowerPalette = [
    new THREE.Color(0xfce36d),
    new THREE.Color(0xf7f1e3),
    new THREE.Color(0xf28b66),
    new THREE.Color(0xb8a3e8),
  ];

  private lastCenterCx = Number.NaN;
  private lastCenterCz = Number.NaN;
  private activeGridRadius = CHUNK_GRID_RADIUS;

  constructor(scene: THREE.Object3D, textures: ProceduralTextureSet) {
    this.scene = scene;

    // WebGL2 DataArrayTexture PBR terrain splatting: layers [0=grass, 1=dirt, 2=sand, 3=cliffRock, 4=snow]
    this.terrainMaterialStandard = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 1.0,
      metalness: 0.0,
      envMapIntensity: 0.55,
    });
    this.terrainMaterialStandard.customProgramCacheKey = () => 'windcrest_terrain_array_pbr_v1';
    this.terrainMaterialStandard.onBeforeCompile = (shader) => {
      shader.uniforms.uGroundAlbedoArray = { value: textures.groundAlbedoArray };
      shader.uniforms.uGroundNormalArray = { value: textures.groundNormalArray };
      shader.uniforms.uGroundAoRoughArray = { value: textures.groundAoRoughArray };
      shader.uniforms.uFogBaseY = ATMOSPHERE_GRADE_UNIFORMS.uFogBaseY;
      shader.uniforms.uFogHeightFalloff = ATMOSPHERE_GRADE_UNIFORMS.uFogHeightFalloff;
      shader.uniforms.uHeightFogStrength = ATMOSPHERE_GRADE_UNIFORMS.uHeightFogStrength;
      shader.uniforms.uLinearFogColor = ATMOSPHERE_GRADE_UNIFORMS.uLinearFogColor;
      shader.uniforms.uGradeShadowTint = ATMOSPHERE_GRADE_UNIFORMS.uGradeShadowTint;
      shader.uniforms.uGradeHighlightTint = ATMOSPHERE_GRADE_UNIFORMS.uGradeHighlightTint;
      shader.uniforms.uGradeStrength = ATMOSPHERE_GRADE_UNIFORMS.uGradeStrength;

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          attribute vec4 aTerrainWeights;
          varying vec4 vTerrainWeights;
          varying vec3 vTerrainWorldPos;
          varying vec3 vTerrainViewT;
          varying vec3 vTerrainViewB;
          `
        )
        .replace(
          '#include <worldpos_vertex>',
          /* glsl */ `
          #include <worldpos_vertex>
          vTerrainWeights = aTerrainWeights;
          vTerrainWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
          vec3 _refUp = abs(normal.z) > 0.9 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 0.0, 1.0);
          vec3 _wt = normalize(cross(_refUp, normal));
          vec3 _wb = normalize(cross(normal, _wt));
          vTerrainViewT = normalize(normalMatrix * _wt);
          vTerrainViewB = normalize(normalMatrix * _wb);
          `
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          uniform highp sampler2DArray uGroundAlbedoArray;
          uniform highp sampler2DArray uGroundNormalArray;
          uniform highp sampler2DArray uGroundAoRoughArray;
          uniform float uFogBaseY;
          uniform float uFogHeightFalloff;
          uniform float uHeightFogStrength;
          uniform vec3 uLinearFogColor;
          varying vec4 vTerrainWeights;
          varying vec3 vTerrainWorldPos;
          varying vec3 vTerrainViewT;
          varying vec3 vTerrainViewB;
          ${LINEAR_GRADE_FUNC_GLSL}
          `
        )
        .replace(
          '#include <map_fragment>',
          /* glsl */ `
          vec2 _tUv1 = vTerrainWorldPos.xz * 0.24;
          vec2 _tUv2 = mat2(0.8, -0.6, 0.6, 0.8) * (vTerrainWorldPos.xz * 0.041);
          float _tBlend = smoothstep(0.25, 0.75, sin(vTerrainWorldPos.x * 0.055) * cos(vTerrainWorldPos.z * 0.055) * 0.5 + 0.5);

          float _wDirt = vTerrainWeights.x;
          float _wSand = vTerrainWeights.y;
          float _wRock = vTerrainWeights.z;
          float _wSnow = vTerrainWeights.w;
          float _wGrass = max(0.0, 1.0 - (_wDirt + _wSand + _wRock + _wSnow));
          float _wSum = max(0.001, _wGrass + _wDirt + _wSand + _wRock + _wSnow);
          _wGrass /= _wSum; _wDirt /= _wSum; _wSand /= _wSum; _wRock /= _wSum; _wSnow /= _wSum;

          vec3 _alb = vec3(0.0);
          vec3 _nrm = vec3(0.0);
          vec2 _aor = vec2(0.0);

          if (_wGrass > 0.01) {
            vec3 _a = mix(texture(uGroundAlbedoArray, vec3(_tUv1, 0.0)).rgb, texture(uGroundAlbedoArray, vec3(_tUv2, 0.0)).rgb, _tBlend * 0.35);
            _alb += _a * _wGrass;
            _nrm += texture(uGroundNormalArray, vec3(_tUv1, 0.0)).xyz * _wGrass;
            _aor += texture(uGroundAoRoughArray, vec3(_tUv1, 0.0)).rg * _wGrass;
          }
          if (_wDirt > 0.01) {
            vec3 _a = mix(texture(uGroundAlbedoArray, vec3(_tUv1, 1.0)).rgb, texture(uGroundAlbedoArray, vec3(_tUv2, 1.0)).rgb, _tBlend * 0.3);
            _alb += _a * _wDirt;
            _nrm += texture(uGroundNormalArray, vec3(_tUv1, 1.0)).xyz * _wDirt;
            _aor += texture(uGroundAoRoughArray, vec3(_tUv1, 1.0)).rg * _wDirt;
          }
          if (_wSand > 0.01) {
            vec3 _a = mix(texture(uGroundAlbedoArray, vec3(_tUv1, 2.0)).rgb, texture(uGroundAlbedoArray, vec3(_tUv2, 2.0)).rgb, _tBlend * 0.35);
            _alb += _a * _wSand;
            _nrm += texture(uGroundNormalArray, vec3(_tUv1, 2.0)).xyz * _wSand;
            _aor += texture(uGroundAoRoughArray, vec3(_tUv1, 2.0)).rg * _wSand;
          }
          if (_wRock > 0.01) {
            vec2 _rUv = vTerrainWorldPos.xz * 0.11 + vec2(0.0, vTerrainWorldPos.y * 0.09);
            vec3 _a = mix(texture(uGroundAlbedoArray, vec3(_rUv, 3.0)).rgb, texture(uGroundAlbedoArray, vec3(_tUv2, 3.0)).rgb, _tBlend * 0.3);
            _alb += _a * _wRock;
            _nrm += texture(uGroundNormalArray, vec3(_rUv, 3.0)).xyz * _wRock;
            _aor += texture(uGroundAoRoughArray, vec3(_rUv, 3.0)).rg * _wRock;
          }
          if (_wSnow > 0.01) {
            vec3 _a = mix(texture(uGroundAlbedoArray, vec3(_tUv1, 4.0)).rgb, texture(uGroundAlbedoArray, vec3(_tUv2, 4.0)).rgb, _tBlend * 0.25);
            _alb += _a * _wSnow;
            _nrm += texture(uGroundNormalArray, vec3(_tUv1, 4.0)).xyz * _wSnow;
            _aor += texture(uGroundAoRoughArray, vec3(_tUv1, 4.0)).rg * _wSnow;
          }

          // Luminance-normalized hue tint so grass stays lush and cliff rock stays dry stone
          vec3 _vc = max(diffuseColor.rgb, vec3(0.02));
          float _vcLuma = max(0.22, dot(_vc, vec3(0.2126, 0.7152, 0.0722)));
          vec3 _hueTint = mix(vec3(1.0), (_vc / _vcLuma) * 0.98, 0.32);
          float _macroMod = 0.94 + 0.12 * (sin(vTerrainWorldPos.x * 0.031 + vTerrainWorldPos.z * 0.027) * 0.5 + 0.5);
          diffuseColor.rgb = min(_alb * _hueTint * _macroMod, vec3(0.74));
          vec3 _wcTerrainNrm = _nrm * 2.0 - 1.0;
          float _wcTerrainAO = _aor.x;
          float _wcTerrainRough = _aor.y;
          `
        )
        .replace(
          '#include <normal_fragment_maps>',
          /* glsl */ `
          {
            vec3 _nVec = normalize(
              normalize(vTerrainViewT) * (_wcTerrainNrm.x * 0.68) +
              normalize(vTerrainViewB) * (_wcTerrainNrm.y * 0.68) +
              normal * max(0.45, _wcTerrainNrm.z)
            );
            normal = _nVec;
          }
          `
        )
        .replace(
          '#include <roughnessmap_fragment>',
          /* glsl */ `
          float roughnessFactor = clamp(roughness * _wcTerrainRough, 0.76, 0.98);
          `
        )
        .replace(
          '#include <aomap_fragment>',
          /* glsl */ `
          {
            float _tAO = mix(1.0, _wcTerrainAO, 0.52);
            reflectedLight.indirectDiffuse *= _tAO;
          }
          `
        )
        .replace(
          '#include <tonemapping_fragment>',
          /* glsl */ `
          #ifdef USE_FOG
            #ifdef FOG_EXP2
              float _baseFog = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );
            #else
              float _baseFog = smoothstep( fogNear, fogFar, vFogDepth );
            #endif
            float _heightAtten = exp( - max(0.0, vTerrainWorldPos.y - uFogBaseY) * uFogHeightFalloff );
            float _heightFog = _baseFog * mix(1.0, _heightAtten, uHeightFogStrength);
            gl_FragColor.rgb = mix( gl_FragColor.rgb, uLinearFogColor, clamp(_heightFog, 0.0, 1.0) );
          #endif
          gl_FragColor.rgb = applyWindcrestGrade(gl_FragColor.rgb);
          #include <tonemapping_fragment>
          `
        )
        .replace(
          '#include <fog_fragment>',
          '// height fog applied in linear space before tonemapping'
        );
    };

    this.terrainMaterialLambert = new THREE.MeshLambertMaterial({
      vertexColors: true,
      map: textures.terrainDetailMap,
    });
    this.terrainMaterialLambert.customProgramCacheKey = () => 'windcrest_terrain_lambert_linear_fog_v1';
    this.terrainMaterialLambert.onBeforeCompile = (shader) => {
      shader.uniforms.uLinearFogColor = ATMOSPHERE_GRADE_UNIFORMS.uLinearFogColor;
      shader.uniforms.uGradeShadowTint = ATMOSPHERE_GRADE_UNIFORMS.uGradeShadowTint;
      shader.uniforms.uGradeHighlightTint = ATMOSPHERE_GRADE_UNIFORMS.uGradeHighlightTint;
      shader.uniforms.uGradeStrength = ATMOSPHERE_GRADE_UNIFORMS.uGradeStrength;
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          uniform vec3 uLinearFogColor;
          ${LINEAR_GRADE_FUNC_GLSL}
          `
        )
        .replace(
          '#include <tonemapping_fragment>',
          /* glsl */ `
          #ifdef USE_FOG
            #ifdef FOG_EXP2
              float _lFog = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );
            #else
              float _lFog = smoothstep( fogNear, fogFar, vFogDepth );
            #endif
            gl_FragColor.rgb = mix( gl_FragColor.rgb, uLinearFogColor, clamp(_lFog, 0.0, 1.0) );
          #endif
          gl_FragColor.rgb = applyWindcrestGrade(gl_FragColor.rgb);
          #include <tonemapping_fragment>
          `
        )
        .replace(
          '#include <fog_fragment>',
          '// fog applied in linear space before tonemapping'
        );
    };

    // Slot-pooled single merged terrain mesh (renders all 9/25 active chunks in 1 draw call, zero foreground clipping)
    const tmpl = new THREE.PlaneGeometry(CHUNK_SIZE, CHUNK_SIZE, TERRAIN_SEGMENTS, TERRAIN_SEGMENTS);
    tmpl.rotateX(-Math.PI / 2);
    const tmplVerts = tmpl.attributes.position.count;
    const tmplUv = tmpl.attributes.uv as THREE.BufferAttribute;
    const tmplIdx = tmpl.index!.array;
    const idxsPerChunk = tmplIdx.length;
    this.terrainVertsPerChunk = tmplVerts;

    const totalVerts = MAX_ACTIVE_CHUNKS * tmplVerts;
    this.terrainPosArr = new Float32Array(totalVerts * 3);
    this.terrainNormArr = new Float32Array(totalVerts * 3);
    this.terrainColArr = new Float32Array(totalVerts * 3);
    this.terrainWeightArr = new Float32Array(totalVerts * 4);
    const uvArr = new Float32Array(totalVerts * 2);
    const indexArr = new Uint16Array(MAX_ACTIVE_CHUNKS * idxsPerChunk);

    for (let s = 0; s < MAX_ACTIVE_CHUNKS; s++) {
      const vBase = s * tmplVerts;
      for (let i = 0; i < tmplVerts; i++) {
        this.terrainPosArr[(vBase + i) * 3 + 1] = -999;
        this.terrainNormArr[(vBase + i) * 3 + 1] = 1;
        uvArr[(vBase + i) * 2] = tmplUv.getX(i);
        uvArr[(vBase + i) * 2 + 1] = tmplUv.getY(i);
      }
      const iBase = s * idxsPerChunk;
      for (let i = 0; i < idxsPerChunk; i++) {
        indexArr[iBase + i] = tmplIdx[i] + vBase;
      }
    }
    tmpl.dispose();

    this.terrainCombinedGeom = new THREE.BufferGeometry();
    this.terrainPosAttr = new THREE.BufferAttribute(this.terrainPosArr, 3);
    this.terrainNormAttr = new THREE.BufferAttribute(this.terrainNormArr, 3);
    this.terrainColAttr = new THREE.BufferAttribute(this.terrainColArr, 3);
    this.terrainWeightAttr = new THREE.BufferAttribute(this.terrainWeightArr, 4);
    this.terrainCombinedGeom.setAttribute('position', this.terrainPosAttr);
    this.terrainCombinedGeom.setAttribute('normal', this.terrainNormAttr);
    this.terrainCombinedGeom.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));
    this.terrainCombinedGeom.setAttribute('color', this.terrainColAttr);
    this.terrainCombinedGeom.setAttribute('aTerrainWeights', this.terrainWeightAttr);
    this.terrainCombinedGeom.setIndex(new THREE.BufferAttribute(indexArr, 1));

    this.terrainMergedMesh = new THREE.Mesh(
      this.terrainCombinedGeom,
      this.useLightweightMaterials ? this.terrainMaterialLambert : this.terrainMaterialStandard
    );
    this.terrainMergedMesh.name = 'TerrainMerged';
    this.terrainMergedMesh.receiveShadow = true;
    this.terrainMergedMesh.castShadow = false;
    this.terrainMergedMesh.frustumCulled = false;
    freezeStaticObject(this.terrainMergedMesh);
    this.scene.add(this.terrainMergedMesh);

    for (let i = MAX_ACTIVE_CHUNKS - 1; i >= 0; i--) {
      this.freeSlots.push(i);
    }

    // Lightweight procedural fallback pools (automatically replaced once bundled .glb files finish loading)
    const trunkMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0.0 });
    const canopyMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.84, metalness: 0.0, flatShading: true });
    const snowCanopyMat = new THREE.MeshStandardMaterial({ color: 0xc2d5df, roughness: 0.86, metalness: 0.0, flatShading: true });
    const rockMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: textures.cliffMap,
      normalMap: textures.cliffNormal,
      normalScale: new THREE.Vector2(0.85, 0.85),
      aoMap: textures.cliffAoRough,
      aoMapIntensity: 0.75,
      roughnessMap: textures.cliffAoRough,
      roughness: 1.0,
      metalness: 0.0,
      flatShading: true,
    });
    const desertRockMat = new THREE.MeshStandardMaterial({
      color: 0xc97448,
      map: textures.sunstoneMap,
      normalMap: textures.sunstoneNormal,
      roughnessMap: textures.sunstoneAoRough,
      roughness: 1.0,
      metalness: 0.0,
      flatShading: true,
    });
    const iceRockMat = new THREE.MeshStandardMaterial({
      color: 0xb0c6d6,
      roughness: 0.80,
      metalness: 0.0,
      flatShading: true,
    });
    const cactusMat = new THREE.MeshStandardMaterial({ color: 0x4b8d56, roughness: 0.86, metalness: 0.0, flatShading: true });
    const ruinMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: textures.stoneMap,
      normalMap: textures.stoneNormal,
      aoMap: textures.stoneAoRough,
      aoMapIntensity: 0.8,
      roughnessMap: textures.stoneAoRough,
      roughness: 1.0,
      metalness: 0.0,
      flatShading: true,
    });
    const flowerMat = new THREE.MeshStandardMaterial({ roughness: 0.72, metalness: 0.0, flatShading: true });

    applyHeightFogAndGrade(rockMat, { groundMoss: true, mossHeight: 1.6 });
    applyHeightFogAndGrade(desertRockMat, { groundMoss: false });
    applyHeightFogAndGrade(ruinMat, { groundMoss: true, mossHeight: 2.0 });

    const grassShader = createGrassMaterial(SUN_DIRECTION, FOG_COLOR, FOG_DENSITY);
    this.grassUniforms = grassShader.uniforms;

    const makeBucket = (cap: number, meshes: THREE.InstancedMesh[]): PoolBucket => {
      const total = MAX_ACTIVE_CHUNKS * cap;
      const matrices: THREE.Matrix4[] = [];
      for (let i = 0; i < total; i++) matrices.push(this.zeroMatrix.clone());
      for (const m of meshes) {
        m.visible = false;
        const stdMat = m.material as THREE.Material;
        this.poolMaterialPairs.set(m, {
          standard: stdMat,
          lambert: createLambertEquivalent(stdMat),
        });
        this.scene.add(m);
      }
      return { capPerChunk: cap, meshes, matrices, activeTotal: 0 };
    };

    const cactusFallbackGeom = new THREE.CylinderGeometry(0.24, 0.28, 2.2, 6);
    cactusFallbackGeom.translate(0, 1.1, 0);

    const archFallbackGeom = new THREE.TorusGeometry(2.0, 0.42, 5, 10, Math.PI);
    archFallbackGeom.translate(0, 2.0, 0);

    this.buckets = {
      tree: makeBucket(MAX_PINE_PER_CHUNK, [
        this.createInstancedPool(createTreeTrunkGeometry(), trunkMat, MAX_ACTIVE_CHUNKS * MAX_PINE_PER_CHUNK, this.treeCastShadows, true),
        this.createInstancedPool(createTreeCanopyGeometry(), canopyMat, MAX_ACTIVE_CHUNKS * MAX_PINE_PER_CHUNK, this.treeCastShadows, true),
      ]),
      oak: makeBucket(MAX_OAK_PER_CHUNK, [
        this.createInstancedPool(createTreeTrunkGeometry(), trunkMat.clone(), MAX_ACTIVE_CHUNKS * MAX_OAK_PER_CHUNK, this.treeCastShadows, true),
        this.createInstancedPool(createTreeCanopyGeometry(), canopyMat.clone(), MAX_ACTIVE_CHUNKS * MAX_OAK_PER_CHUNK, this.treeCastShadows, true),
      ]),
      snow_pine: makeBucket(MAX_SNOW_PINE_PER_CHUNK, [
        this.createInstancedPool(createTreeTrunkGeometry(), trunkMat.clone(), MAX_ACTIVE_CHUNKS * MAX_SNOW_PINE_PER_CHUNK, this.treeCastShadows, true),
        this.createInstancedPool(createTreeCanopyGeometry(), snowCanopyMat, MAX_ACTIVE_CHUNKS * MAX_SNOW_PINE_PER_CHUNK, this.treeCastShadows, true),
      ]),
      boulder: makeBucket(MAX_BOULDER_PER_CHUNK, [
        this.createInstancedPool(createBoulderGeometry(), rockMat, MAX_ACTIVE_CHUNKS * MAX_BOULDER_PER_CHUNK, false, true),
      ]),
      desert_rock: makeBucket(MAX_DESERT_ROCK_PER_CHUNK, [
        this.createInstancedPool(createBoulderGeometry(), desertRockMat, MAX_ACTIVE_CHUNKS * MAX_DESERT_ROCK_PER_CHUNK, false, true),
      ]),
      ice_rock: makeBucket(MAX_ICE_ROCK_PER_CHUNK, [
        this.createInstancedPool(createBoulderGeometry(), iceRockMat, MAX_ACTIVE_CHUNKS * MAX_ICE_ROCK_PER_CHUNK, false, true),
      ]),
      bush: makeBucket(MAX_BUSH_PER_CHUNK, [
        this.createInstancedPool(createBushGeometry(), canopyMat.clone(), MAX_ACTIVE_CHUNKS * MAX_BUSH_PER_CHUNK, false, true),
      ]),
      cactus: makeBucket(MAX_CACTUS_PER_CHUNK, [
        this.createInstancedPool(cactusFallbackGeom, cactusMat, MAX_ACTIVE_CHUNKS * MAX_CACTUS_PER_CHUNK, false, true),
      ]),
      ruin: makeBucket(MAX_RUIN_PER_CHUNK, [
        this.createInstancedPool(createRuinGeometry(), ruinMat, MAX_ACTIVE_CHUNKS * MAX_RUIN_PER_CHUNK, false, true),
      ]),
      ruin_arch: makeBucket(MAX_ARCH_PER_CHUNK, [
        this.createInstancedPool(archFallbackGeom, ruinMat.clone(), MAX_ACTIVE_CHUNKS * MAX_ARCH_PER_CHUNK, false, true),
      ]),
    };

    const totalGrass = MAX_ACTIVE_CHUNKS * MAX_GRASS_PER_CHUNK;
    for (let i = 0; i < totalGrass; i++) {
      this.grassMatrices.push(this.zeroMatrix.clone());
      this.grassColors.push(new THREE.Color(0xffffff));
    }
    this.grass = this.createInstancedPool(
      createGrassTuftGeometry(),
      grassShader.material,
      totalGrass,
      false,
      false
    );
    this.grass.count = 0;
    this.grass.visible = false;

    const totalFlowers = MAX_ACTIVE_CHUNKS * MAX_FLOWERS_PER_CHUNK;
    for (let i = 0; i < totalFlowers; i++) {
      this.flowerMatrices.push(this.zeroMatrix.clone());
      this.flowerColors.push(new THREE.Color(0xffffff));
    }
    this.wildflowers = this.createInstancedPool(
      createWildflowerGeometry(),
      flowerMat,
      totalFlowers,
      false,
      false
    );
    this.wildflowers.count = 0;
    this.wildflowers.visible = false;
    this.poolMaterialPairs.set(this.wildflowers, {
      standard: flowerMat,
      lambert: createLambertEquivalent(flowerMat),
    });

    // Warm hand-painted cobblestone path curving from Spawn & Base Camp up the hill to the Watchtower stairs (1 draw call)
    const cobbleGeom = new THREE.CylinderGeometry(0.46, 0.54, 0.14, 7);
    const cobbleMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: textures.stoneMap,
      normalMap: textures.stoneNormal,
      aoMap: textures.stoneAoRough,
      aoMapIntensity: 0.75,
      roughnessMap: textures.stoneAoRough,
      roughness: 1.0,
      metalness: 0.0,
      flatShading: true,
    });
    applyHeightFogAndGrade(cobbleMat, { groundMoss: true, mossHeight: 0.25 });
    const cobblePalette = [
      new THREE.Color(0xe6d4b3),
      new THREE.Color(0xd9c29c),
      new THREE.Color(0xcfb48b),
      new THREE.Color(0xeadcc0),
      new THREE.Color(0xc9a882),
    ];
    const cobbleRng = createSeededRng(20261225);
    const stairFootX = LANDMARK_X + Math.sin(Math.atan2(-1.4, 3.6)) * 9.0;
    const stairFootZ = LANDMARK_Z + Math.cos(Math.atan2(-1.4, 3.6)) * 9.0;
    const pathSteps = 44;
    const maxCobbles = pathSteps * 3 + 12;
    this.cobblestones = new THREE.InstancedMesh(cobbleGeom, cobbleMat, maxCobbles);
    this.cobblestones.castShadow = false;
    this.cobblestones.receiveShadow = true;
    this.cobblestones.frustumCulled = false;

    const upVec = new THREE.Vector3(0, 1, 0);
    const slopeNorm = new THREE.Vector3();
    const tiltQuat = new THREE.Quaternion();
    const yawQuat = new THREE.Quaternion();
    let cobbleIdx = 0;

    for (let s = 0; s <= pathSteps && cobbleIdx < maxCobbles; s++) {
      const t = s / pathSteps;
      // Smooth scenic road curving from near Spawn past Watchtower Base Camp straight to the Watchtower stairs
      const cx =
        (1 - t) * (1 - t) * 4.0 +
        2 * (1 - t) * t * 29.5 +
        t * t * stairFootX;
      const cz =
        (1 - t) * (1 - t) * -6.0 +
        2 * (1 - t) * t * -42.0 +
        t * t * stairFootZ;

      const tNext = Math.min(1, t + 0.02);
      const nx =
        (1 - tNext) * (1 - tNext) * 4.0 +
        2 * (1 - tNext) * tNext * 29.5 +
        tNext * tNext * stairFootX;
      const nz =
        (1 - tNext) * (1 - tNext) * -6.0 +
        2 * (1 - tNext) * tNext * -42.0 +
        tNext * tNext * stairFootZ;
      const tanLen = Math.max(0.001, Math.hypot(nx - cx, nz - cz));
      const rightX = -(nz - cz) / tanLen;
      const rightZ = (nx - cx) / tanLen;

      // 3 staggered warm paving stones across road width (center + left/right border stones)
      const laneOffsets = [0, -0.92, 0.92];
      for (let lane = 0; lane < laneOffsets.length && cobbleIdx < maxCobbles; lane++) {
        if (lane > 0 && cobbleRng() < 0.22) continue;
        const off = laneOffsets[lane] + (cobbleRng() - 0.5) * 0.28;
        const jitterAlong = (cobbleRng() - 0.5) * 0.42;
        const sx = cx + rightX * off + ((nx - cx) / tanLen) * jitterAlong;
        const sz = cz + rightZ * off + ((nz - cz) / tanLen) * jitterAlong;
        const sy = getTerrainHeight(sx, sz);
        if (sy < WATER_LEVEL + 1.0) continue;

        const hL = getTerrainHeight(sx - 0.5, sz);
        const hR = getTerrainHeight(sx + 0.5, sz);
        const hD = getTerrainHeight(sx, sz - 0.5);
        const hU = getTerrainHeight(sx, sz + 0.5);
        slopeNorm.set(hL - hR, 1.0, hD - hU).normalize();
        tiltQuat.setFromUnitVectors(upVec, slopeNorm);
        yawQuat.setFromAxisAngle(upVec, cobbleRng() * Math.PI * 2);

        const scaleX = (lane === 0 ? 1.18 : 0.85) * (0.85 + cobbleRng() * 0.35);
        const scaleZ = (lane === 0 ? 0.96 : 0.78) * (0.85 + cobbleRng() * 0.35);
        this.dummyObj.position.set(sx, sy + 0.015, sz);
        this.dummyObj.quaternion.copy(tiltQuat).multiply(yawQuat);
        this.dummyObj.scale.set(scaleX, 0.75 + cobbleRng() * 0.3, scaleZ);
        this.dummyObj.updateMatrix();
        this.cobblestones.setMatrixAt(cobbleIdx, this.dummyObj.matrix);
        this.cobblestones.setColorAt(
          cobbleIdx,
          cobblePalette[Math.floor(cobbleRng() * cobblePalette.length)]
        );
        cobbleIdx++;
      }
    }
    this.cobblestones.count = cobbleIdx;
    this.cobblestones.instanceMatrix.needsUpdate = true;
    if (this.cobblestones.instanceColor) this.cobblestones.instanceColor.needsUpdate = true;
    freezeStaticObject(this.cobblestones);
    this.poolMaterialPairs.set(this.cobblestones, {
      standard: cobbleMat,
      lambert: createLambertEquivalent(cobbleMat),
    });

    this.scene.add(this.grass, this.wildflowers, this.cobblestones);
  }

  /**
   * Registers world-space exclusion circles (chests, camps, forge) so random chunk props
   * never spawn inside interactive points of interest.
   */
  public setExtraClearZones(zones: ReadonlyArray<CircleCollider>): void {
    this.extraClearZones = zones.map((z) => ({ x: z.x, z: z.z, radius: z.radius }));
  }

  /**
   * Swaps procedural fallback instanced meshes for sculpted `.glb` submeshes
   * while preserving every already-streamed chunk's exact transform matrices.
   */
  public applySculptedPool(
    kind: SculptedPoolKind,
    parts: SubMeshPart[],
    castShadow: boolean,
    receiveShadow: boolean
  ): void {
    if (parts.length === 0) return;

    const bucket = this.buckets[kind];
    const count = bucket.matrices.length;
    const isTreeKind = kind === 'tree' || kind === 'oak' || kind === 'snow_pine';
    const effectiveCastShadow = isTreeKind ? castShadow && this.treeCastShadows && kind === 'tree' : castShadow;

    const newPools: THREE.InstancedMesh[] = parts.map((part, idx) => {
      const lambertMat = createLambertEquivalent(part.material);
      const activeMat = this.useLightweightMaterials ? lambertMat : part.material;
      const inst = new THREE.InstancedMesh(part.geometry, activeMat, count);
      inst.castShadow = isTreeKind && parts.length > 1 ? effectiveCastShadow && idx === 0 : effectiveCastShadow;
      inst.receiveShadow = receiveShadow;
      inst.frustumCulled = false;
      inst.count = 0;
      inst.visible = false;
      for (let i = 0; i < count; i++) {
        inst.setMatrixAt(i, this.zeroMatrix);
      }
      inst.instanceMatrix.needsUpdate = true;
      freezeStaticObject(inst);
      this.poolMaterialPairs.set(inst, {
        standard: part.material,
        lambert: lambertMat,
      });
      this.scene.add(inst);
      return inst;
    });

    for (const old of bucket.meshes) {
      this.scene.remove(old);
      old.geometry.dispose();
      const pair = this.poolMaterialPairs.get(old);
      if (pair) {
        pair.standard.dispose();
        if (pair.lambert !== pair.standard) pair.lambert.dispose();
        this.poolMaterialPairs.delete(old);
      }
    }

    bucket.meshes = newPools;
    this.cullDirty = true;
  }

  private createInstancedPool(
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    count: number,
    castShadow: boolean,
    receiveShadow: boolean
  ): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(geometry, material, count);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;
    mesh.frustumCulled = false;
    mesh.count = 0;

    for (let i = 0; i < count; i++) {
      mesh.setMatrixAt(i, this.zeroMatrix);
      mesh.setColorAt(i, this.whiteColor);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    freezeStaticObject(mesh);
    return mesh;
  }

  /**
   * Resolves smooth circle-vs-circle pushback against every tree trunk, boulder, cactus, and ruin
   * in the player's current chunk and neighboring chunks (zero allocations).
   * Skips horizontal pushback when the player is standing cleanly above a climbable boulder/ruin top.
   */
  public resolveCircleCollisions(position: THREE.Vector3, playerRadius = 0.45): void {
    const baseCx = Math.floor(position.x / CHUNK_SIZE);
    const baseCz = Math.floor(position.z / CHUNK_SIZE);

    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const key = `${baseCx + dx},${baseCz + dz}`;
        const chunk = this.activeChunks.get(key);
        if (!chunk) continue;

        const list = chunk.colliders;
        for (let i = 0; i < list.length; i++) {
          const c = list[i];
          if (c.climbable && c.topY !== undefined && position.y >= c.topY - 0.35) {
            continue;
          }
          const ox = position.x - c.x;
          const oz = position.z - c.z;
          const minDist = c.radius + playerRadius;
          const distSq = ox * ox + oz * oz;

          if (distSq < minDist * minDist && distSq > 0.00001) {
            const dist = Math.sqrt(distSq);
            const push = (minDist - dist) / dist;
            position.x += ox * push;
            position.z += oz * push;
          }
        }
      }
    }
  }

  /**
   * Returns the top walkable surface height if the player is standing atop a climbed boulder or ruin.
   */
  public getClimbableFloorY(x: number, z: number, currentY: number): number {
    const baseCx = Math.floor(x / CHUNK_SIZE);
    const baseCz = Math.floor(z / CHUNK_SIZE);
    let bestY = -Infinity;

    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const chunk = this.activeChunks.get(`${baseCx + dx},${baseCz + dz}`);
        if (!chunk) continue;
        const list = chunk.colliders;
        for (let i = 0; i < list.length; i++) {
          const c = list[i];
          if (!c.climbable || c.topY === undefined) continue;
          if (currentY < c.topY - 0.45) continue;
          const ox = x - c.x;
          const oz = z - c.z;
          const r = c.radius + 0.2;
          if (ox * ox + oz * oz <= r * r && c.topY > bestY) {
            bestY = c.topY;
          }
        }
      }
    }
    return bestY;
  }

  /**
   * Zero-allocation probe for a climbable boulder or ruin wall immediately ahead of the explorer.
   */
  public findClimbableObstacle(
    pos: THREE.Vector3,
    dirX: number,
    dirZ: number,
    playerRadius: number,
    outHit: ClimbHitInfo
  ): boolean {
    const baseCx = Math.floor(pos.x / CHUNK_SIZE);
    const baseCz = Math.floor(pos.z / CHUNK_SIZE);

    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const chunk = this.activeChunks.get(`${baseCx + dx},${baseCz + dz}`);
        if (!chunk) continue;
        const list = chunk.colliders;
        for (let i = 0; i < list.length; i++) {
          const c = list[i];
          if (!c.climbable || c.topY === undefined) continue;
          const heightAboveFeet = c.topY - pos.y;
          if (heightAboveFeet < 0.7 || heightAboveFeet > 4.6) continue;

          const ox = pos.x - c.x;
          const oz = pos.z - c.z;
          const dist = Math.hypot(ox, oz);
          const contactDist = c.radius + playerRadius + 0.45;
          if (dist > contactDist || dist < 0.05) continue;

          const nx = ox / dist;
          const nz = oz / dist;
          // Player must be pushing toward the obstacle face
          const pushingInto = -(nx * dirX + nz * dirZ);
          if (pushingInto < 0.35) continue;

          outHit.normalX = nx;
          outHit.normalZ = nz;
          outHit.wallX = c.x + nx * (c.radius + playerRadius + 0.06);
          outHit.wallZ = c.z + nz * (c.radius + playerRadius + 0.06);
          outHit.topY = c.topY;
          return true;
        }
      }
    }
    return false;
  }

  /**
   * Zero-allocation probe for a steep stone ruin or tall boulder face immediately beside the explorer
   * for kinetic Wall-Running.
   */
  public findWallRunObstacle(
    pos: THREE.Vector3,
    moveDirX: number,
    moveDirZ: number,
    playerRadius: number,
    outHit: ClimbHitInfo
  ): boolean {
    const baseCx = Math.floor(pos.x / CHUNK_SIZE);
    const baseCz = Math.floor(pos.z / CHUNK_SIZE);

    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const chunk = this.activeChunks.get(`${baseCx + dx},${baseCz + dz}`);
        if (!chunk) continue;
        const list = chunk.colliders;
        for (let i = 0; i < list.length; i++) {
          const c = list[i];
          if (!c.climbable || c.topY === undefined) continue;
          const heightAboveFeet = c.topY - pos.y;
          if (heightAboveFeet < 1.35 || heightAboveFeet > 8.5) continue;
          if (c.radius < 0.72) continue;

          const ox = pos.x - c.x;
          const oz = pos.z - c.z;
          const dist = Math.hypot(ox, oz);
          const contactDist = c.radius + playerRadius + 0.65;
          if (dist > contactDist || dist < 0.05) continue;

          const nx = ox / dist;
          const nz = oz / dist;
          // Glancing/tangential angle alongside the wall face (not straight into it)
          const dot = nx * moveDirX + nz * moveDirZ;
          if (dot < -0.68 || dot > 0.32) continue;

          outHit.normalX = nx;
          outHit.normalZ = nz;
          outHit.wallX = c.x + nx * (c.radius + playerRadius + 0.08);
          outHit.wallZ = c.z + nz * (c.radius + playerRadius + 0.08);
          outHit.topY = c.topY;
          return true;
        }
      }
    }
    return false;
  }

  public prewarmAround(x: number, z: number): void {
    const centerCx = Math.floor(x / CHUNK_SIZE);
    const centerCz = Math.floor(z / CHUNK_SIZE);
    this.updateDesiredGrid(centerCx, centerCz);

    let built = 0;
    while (this.pendingQueue.length > 0 && built < 9) {
      const next = this.pendingQueue.shift()!;
      if (!this.activeChunks.has(next.key)) {
        this.buildChunk(next.cx, next.cz, next.key);
        built++;
      }
    }
  }

  /**
   * Passes the live explorer world position and dynamic bend radius (boots, dodge-roll, hoverboard)
   * directly into the instanced grass vertex shader with zero per-frame allocations.
   */
  public setPlayerGrassInteraction(playerPos: THREE.Vector3, radius: number): void {
    this.grassUniforms.uPlayerPos.value.copy(playerPos);
    this.grassUniforms.uPlayerRadius.value = radius;
  }

  public update(playerPos: THREE.Vector3, camera: THREE.PerspectiveCamera, elapsedTime: number): void {
    this.grassUniforms.uTime.value = elapsedTime;

    // Distance-cull Watchtower cobblestone road when player is in Sunstone/Frostpeak
    const cdx = playerPos.x - 18;
    const cdz = playerPos.z + 34;
    this.cobblestones.visible = cdx * cdx + cdz * cdz <= 135 * 135;

    const centerCx = Math.floor(playerPos.x / CHUNK_SIZE);
    const centerCz = Math.floor(playerPos.z / CHUNK_SIZE);

    if (centerCx !== this.lastCenterCx || centerCz !== this.lastCenterCz) {
      this.updateDesiredGrid(centerCx, centerCz);
    }

    // Hard budget: max 1 chunk generated per frame to eliminate hitching
    while (this.pendingQueue.length > 0) {
      const next = this.pendingQueue.shift()!;
      if (!this.desiredKeys.has(next.key) || this.activeChunks.has(next.key)) {
        continue;
      }
      if (this.freeSlots.length === 0) break;
      this.buildChunk(next.cx, next.cz, next.key);
      break;
    }

    // Re-compact frustum + fog-range instances only when chunks change or camera moves/turns
    this.cullFrameCounter++;
    let needsCompact = this.cullDirty;
    if (!needsCompact && (this.cullFrameCounter & 3) === 0) {
      camera.getWorldDirection(this.tmpCamDir);
      const camMoveSq = this.lastCullPos.distanceToSquared(camera.position);
      const camDirDot = this.lastCullDir.dot(this.tmpCamDir);
      if (camMoveSq > 3.24 || camDirDot < 0.9986) {
        needsCompact = true;
      }
    }

    if (needsCompact) {
      this.refreshVisibleInstances(playerPos, camera);
    }
  }

  /**
   * Compacts all active prop, grass, and wildflower InstancedMeshes to ONLY chunks inside
   * the live camera frustum and fog distance with zero per-frame allocations.
   */
  private refreshVisibleInstances(focusPos: THREE.Vector3, camera: THREE.PerspectiveCamera): void {
    this.cullDirty = false;
    this.lastCullPos.copy(camera.position);
    camera.getWorldDirection(this.lastCullDir);

    this.projScreenMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.projScreenMatrix);

    for (let k = 0; k < POOL_KINDS.length; k++) {
      this.bucketWriteCounts[POOL_KINDS[k]] = 0;
    }
    let grassWrite = 0;
    let flowerWrite = 0;
    const grassLimit = this.grassDensityCap;
    const allowFlowers = !this.useLightweightMaterials;

    const camX = camera.position.x;
    const camZ = camera.position.z;
    const fwdLen = Math.hypot(this.lastCullDir.x, this.lastCullDir.z) || 1;
    const fwdX = this.lastCullDir.x / fwdLen;
    const fwdZ = this.lastCullDir.z / fwdLen;

    for (const chunk of this.activeChunks.values()) {
      const inFrustum = this.frustum.intersectsSphere(chunk.boundingSphere);
      if (!inFrustum) continue;
      const cdx = chunk.centerX - focusPos.x;
      const cdz = chunk.centerZ - focusPos.z;
      const chunkDistSq = cdx * cdx + cdz * cdz;
      const slot = chunk.slot;

      for (let k = 0; k < POOL_KINDS.length; k++) {
        const kind = POOL_KINDS[k];
        const count = chunk.counts[kind];
        if (count === 0) continue;
        const maxDistSq = BUCKET_MAX_DIST_SQ[kind];
        // Quick chunk-level reject (chunk half-diagonal = 46m)
        const maxChunkDist = Math.sqrt(maxDistSq) + 46;
        if (chunkDistSq > maxChunkDist * maxChunkDist) continue;

        const bucket = this.buckets[kind];
        const srcBase = slot * bucket.capPerChunk;
        const meshes = bucket.meshes;
        let writeIdx = this.bucketWriteCounts[kind];
        for (let i = 0; i < count; i++) {
          const mat = bucket.matrices[srcBase + i];
          const ex = mat.elements[12];
          const ez = mat.elements[14];
          const pdx = ex - focusPos.x;
          const pdz = ez - focusPos.z;
          if (pdx * pdx + pdz * pdz > maxDistSq) continue;

          // Wide 75-deg camera-forward cone check (prevents behind/side props in edge chunks)
          const rcx = ex - camX;
          const rcz = ez - camZ;
          const rcDistSq = rcx * rcx + rcz * rcz;
          if (rcDistSq > 100) {
            const forwardProj = rcx * fwdX + rcz * fwdZ;
            if (forwardProj < 0 || forwardProj * forwardProj < rcDistSq * 0.0625) continue;
          }

          for (let m = 0; m < meshes.length; m++) {
            meshes[m].setMatrixAt(writeIdx, mat);
          }
          writeIdx++;
        }
        this.bucketWriteCounts[kind] = writeIdx;
      }

      const grassCullSq = this.grassDrawDist * this.grassDrawDist;
      if (chunk.grassCount > 0 && chunkDistSq <= (this.grassDrawDist + 46) * (this.grassDrawDist + 46)) {
        const gCount = chunk.grassCount < grassLimit ? chunk.grassCount : grassLimit;
        const srcBase = slot * MAX_GRASS_PER_CHUNK;
        for (let i = 0; i < gCount; i++) {
          const srcIdx = srcBase + i;
          const mat = this.grassMatrices[srcIdx];
          const ex = mat.elements[12];
          const ez = mat.elements[14];
          const pdx = ex - focusPos.x;
          const pdz = ez - focusPos.z;
          if (pdx * pdx + pdz * pdz > grassCullSq) continue;
          const rcx = ex - camX;
          const rcz = ez - camZ;
          const rcDistSq = rcx * rcx + rcz * rcz;
          if (rcDistSq > 64) {
            const forwardProj = rcx * fwdX + rcz * fwdZ;
            if (forwardProj < 0 || forwardProj * forwardProj < rcDistSq * 0.08) continue;
          }
          this.grass.setMatrixAt(grassWrite, mat);
          this.grass.setColorAt(grassWrite, this.grassColors[srcIdx]);
          grassWrite++;
        }
      }

      if (allowFlowers && chunk.flowerCount > 0 && chunkDistSq <= (48 + 46) * (48 + 46)) {
        const fCount = Math.min(chunk.flowerCount, this.flowerDensityCap);
        const srcBase = slot * MAX_FLOWERS_PER_CHUNK;
        for (let i = 0; i < fCount; i++) {
          const srcIdx = srcBase + i;
          const mat = this.flowerMatrices[srcIdx];
          const ex = mat.elements[12];
          const ez = mat.elements[14];
          const pdx = ex - focusPos.x;
          const pdz = ez - focusPos.z;
          if (pdx * pdx + pdz * pdz > FLOWER_CULL_DIST_SQ) continue;
          const rcx = ex - camX;
          const rcz = ez - camZ;
          const rcDistSq = rcx * rcx + rcz * rcz;
          if (rcDistSq > 64) {
            const forwardProj = rcx * fwdX + rcz * fwdZ;
            if (forwardProj < 0 || forwardProj * forwardProj < rcDistSq * 0.08) continue;
          }
          this.wildflowers.setMatrixAt(flowerWrite, mat);
          this.wildflowers.setColorAt(flowerWrite, this.flowerColors[srcIdx]);
          flowerWrite++;
        }
      }
    }

    for (let k = 0; k < POOL_KINDS.length; k++) {
      const kind = POOL_KINDS[k];
      const count = this.bucketWriteCounts[kind];
      const meshes = this.buckets[kind].meshes;
      for (let m = 0; m < meshes.length; m++) {
        meshes[m].count = count;
        meshes[m].visible = count > 0;
        if (count > 0) {
          meshes[m].instanceMatrix.needsUpdate = true;
        }
      }
    }

    this.grass.count = grassWrite;
    this.grass.visible = grassWrite > 0;
    if (grassWrite > 0) {
      this.grass.instanceMatrix.needsUpdate = true;
      if (this.grass.instanceColor) this.grass.instanceColor.needsUpdate = true;
    }

    this.wildflowers.count = flowerWrite;
    this.wildflowers.visible = allowFlowers && flowerWrite > 0;
    if (allowFlowers && flowerWrite > 0) {
      this.wildflowers.instanceMatrix.needsUpdate = true;
      if (this.wildflowers.instanceColor) this.wildflowers.instanceColor.needsUpdate = true;
    }
  }

  private updateDesiredGrid(centerCx: number, centerCz: number): void {
    this.lastCenterCx = centerCx;
    this.lastCenterCz = centerCz;
    this.desiredKeys.clear();
    this.pendingQueue.length = 0;

    const r = this.activeGridRadius;
    for (let dz = -r; dz <= r; dz++) {
      for (let dx = -r; dx <= r; dx++) {
        const cx = centerCx + dx;
        const cz = centerCz + dz;
        const key = `${cx},${cz}`;
        this.desiredKeys.add(key);

        if (!this.activeChunks.has(key)) {
          this.pendingQueue.push({ key, cx, cz, distSq: dx * dx + dz * dz });
        }
      }
    }

    for (const [key, chunk] of this.activeChunks) {
      if (!this.desiredKeys.has(key)) {
        this.unloadChunk(chunk);
        this.activeChunks.delete(key);
      }
    }

    this.pendingQueue.sort((a, b) => a.distSq - b.distSq);
  }

  private acquireTerrainGeometry(): THREE.BufferGeometry {
    const recycled = this.geometryPool.pop();
    if (recycled) return recycled;

    const geom = new THREE.PlaneGeometry(CHUNK_SIZE, CHUNK_SIZE, TERRAIN_SEGMENTS, TERRAIN_SEGMENTS);
    geom.rotateX(-Math.PI / 2);
    const vertCount = geom.attributes.position.count;
    geom.setAttribute('color', new THREE.BufferAttribute(new Float32Array(vertCount * 3), 3));
    geom.setAttribute('aTerrainWeights', new THREE.BufferAttribute(new Float32Array(vertCount * 4), 4));
    return geom;
  }

  private buildChunk(cx: number, cz: number, key: string): void {
    const slot = this.freeSlots.pop();
    if (slot === undefined) return;

    const originX = cx * CHUNK_SIZE;
    const originZ = cz * CHUNK_SIZE;
    const centerX = originX + CHUNK_SIZE * 0.5;
    const centerZ = originZ + CHUNK_SIZE * 0.5;

    const geom = this.acquireTerrainGeometry();
    const pos = geom.attributes.position as THREE.BufferAttribute;
    const col = geom.attributes.color as THREE.BufferAttribute;
    const weights = geom.attributes.aTerrainWeights as THREE.BufferAttribute;
    const bw = this.biomeWeightsScratch;

    let minH = Infinity;
    let maxH = -Infinity;
    for (let i = 0; i < pos.count; i++) {
      const worldX = centerX + pos.getX(i);
      const worldZ = centerZ + pos.getZ(i);

      const h = getTerrainHeight(worldX, worldZ);
      const slope = getTerrainSlope(worldX, worldZ);
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;

      pos.setY(i, h);
      sampleTerrainColor(worldX, worldZ, h, slope, this.scratchColor);
      col.setXYZ(i, this.scratchColor.r, this.scratchColor.g, this.scratchColor.b);

      // Compute PBR DataArrayTexture layer weights: (dirt, sand, cliffRock, snow); grass = remainder
      getBiomeWeights(worldX, worldZ, bw);
      const trail = bw.emerald > 0.35 && h > 1.0 && slope < 0.42 ? getTrailFactor(worldX, worldZ) : 0;
      let wDirt = trail * 0.92 * bw.emerald;
      let wSand = (1 - smoothstep(0.8, 2.8, h)) * bw.emerald + bw.sunstone * (1 - smoothstep(0.24, 0.50, slope));
      let wRock = smoothstep(0.22, 0.52, slope) + bw.emerald * smoothstep(19, 28, h) * 0.65;
      let wSnow = bw.frostpeak * smoothstep(9, 20, h) * (1 - smoothstep(0.28, 0.56, slope));
      const sum = wDirt + wSand + wRock + wSnow;
      if (sum > 1.0) {
        const inv = 1.0 / sum;
        wDirt *= inv;
        wSand *= inv;
        wRock *= inv;
        wSnow *= inv;
      }
      weights.setXYZW(i, wDirt, wSand, wRock, wSnow);
    }

    pos.needsUpdate = true;
    col.needsUpdate = true;
    weights.needsUpdate = true;
    geom.computeVertexNormals();
    geom.computeBoundingSphere();

    // Write chunk directly into its slot of the single merged terrain mesh (1 draw call for all chunks)
    const normAttr = geom.attributes.normal as THREE.BufferAttribute;
    const vBase = slot * this.terrainVertsPerChunk;
    for (let i = 0; i < pos.count; i++) {
      const dst3 = (vBase + i) * 3;
      const dst4 = (vBase + i) * 4;
      this.terrainPosArr[dst3] = centerX + pos.getX(i);
      this.terrainPosArr[dst3 + 1] = pos.getY(i);
      this.terrainPosArr[dst3 + 2] = centerZ + pos.getZ(i);
      this.terrainNormArr[dst3] = normAttr.getX(i);
      this.terrainNormArr[dst3 + 1] = normAttr.getY(i);
      this.terrainNormArr[dst3 + 2] = normAttr.getZ(i);
      this.terrainColArr[dst3] = col.getX(i);
      this.terrainColArr[dst3 + 1] = col.getY(i);
      this.terrainColArr[dst3 + 2] = col.getZ(i);
      this.terrainWeightArr[dst4] = weights.getX(i);
      this.terrainWeightArr[dst4 + 1] = weights.getY(i);
      this.terrainWeightArr[dst4 + 2] = weights.getZ(i);
      this.terrainWeightArr[dst4 + 3] = weights.getW(i);
    }
    this.terrainPosAttr.needsUpdate = true;
    this.terrainNormAttr.needsUpdate = true;
    this.terrainColAttr.needsUpdate = true;
    this.terrainWeightAttr.needsUpdate = true;
    this.geometryPool.push(geom);

    // Keep lightweight placeholder mesh reference (not added to scene) for ActiveChunk compatibility
    const mesh = this.terrainMergedMesh;

    const colliders: CircleCollider[] = [];
    const { counts, grassCount, flowerCount } = this.populateChunkProps(
      cx,
      cz,
      originX,
      originZ,
      slot,
      colliders
    );

    const midY = (minH + maxH) * 0.5 + 3.0;
    const halfSpanY = (maxH - minH) * 0.5 + 6.0;
    const sphereRadius = Math.hypot(CHUNK_SIZE * 0.72, halfSpanY) + 4.0;
    const boundingSphere = new THREE.Sphere(new THREE.Vector3(centerX, midY, centerZ), sphereRadius);

    this.activeChunks.set(key, {
      key,
      cx,
      cz,
      centerX,
      centerZ,
      boundingSphere,
      slot,
      mesh,
      colliders,
      counts,
      grassCount,
      flowerCount,
    });
    this.cullDirty = true;
  }

  private writeBucketInstance(
    kind: SculptedPoolKind,
    slot: number,
    localIdx: number,
    matrix: THREE.Matrix4
  ): void {
    const b = this.buckets[kind];
    const idx = slot * b.capPerChunk + localIdx;
    b.matrices[idx].copy(matrix);
  }

  private clearRemainingBucket(kind: SculptedPoolKind, slot: number, usedCount: number): void {
    const b = this.buckets[kind];
    const base = slot * b.capPerChunk;
    for (let i = usedCount; i < b.capPerChunk; i++) {
      b.matrices[base + i].copy(this.zeroMatrix);
    }
  }

  private populateChunkProps(
    cx: number,
    cz: number,
    originX: number,
    originZ: number,
    slot: number,
    colliders: CircleCollider[]
  ): { counts: Record<SculptedPoolKind, number>; grassCount: number; flowerCount: number } {
    const seed = ((cx * 73856093) ^ (cz * 19349663) ^ 0x5f3759df) | 0;
    const rng = createSeededRng(seed);

    const counts: Record<SculptedPoolKind, number> = {
      tree: 0,
      oak: 0,
      snow_pine: 0,
      boulder: 0,
      desert_rock: 0,
      ice_rock: 0,
      bush: 0,
      cactus: 0,
      ruin: 0,
      ruin_arch: 0,
    };

    const isClearZone = (wx: number, wz: number, margin: number): boolean => {
      const dSpawn = (wx - SPAWN_X) * (wx - SPAWN_X) + (wz - SPAWN_Z) * (wz - SPAWN_Z);
      if (dSpawn < margin * margin) return true;
      const dTower = (wx - LANDMARK_X) * (wx - LANDMARK_X) + (wz - LANDMARK_Z) * (wz - LANDMARK_Z);
      if (dTower < (margin + 7.5) * (margin + 7.5)) return true;
      const dSun = (wx - SUNSTONE_X) * (wx - SUNSTONE_X) + (wz - SUNSTONE_Z) * (wz - SUNSTONE_Z);
      if (dSun < (margin + 12) * (margin + 12)) return true;
      const dFrost = (wx - FROSTPEAK_X) * (wx - FROSTPEAK_X) + (wz - FROSTPEAK_Z) * (wz - FROSTPEAK_Z);
      if (dFrost < (margin + 10) * (margin + 10)) return true;
      for (let i = 0; i < this.extraClearZones.length; i++) {
        const z = this.extraClearZones[i];
        const dx = wx - z.x;
        const dz = wz - z.z;
        const r = z.radius + margin * 0.25;
        if (dx * dx + dz * dz < r * r) return true;
      }
      return false;
    };

    // 1. Biome-Aware Trees (Emerald Coast: Broadleaf Oaks + Pines; Frostpeak: Snow-Dusted Pines)
    for (let attempt = 0; attempt < 22; attempt++) {
      const wx = originX + rng() * CHUNK_SIZE;
      const wz = originZ + rng() * CHUNK_SIZE;
      if (isClearZone(wx, wz, 8.5)) continue;

      const biome = getBiomeAt(wx, wz);
      if (biome === 'sunstone') continue;

      const h = getTerrainHeight(wx, wz);
      const maxH = biome === 'frostpeak' ? 29.5 : 20.5;
      if (h < WATER_LEVEL + 1.8 || h > maxH) continue;
      if (getTerrainSlope(wx, wz) > 0.34) continue;
      if (biome === 'emerald' && getTrailFactor(wx, wz) > 0.28) continue;

      const scale = 0.82 + rng() * 0.52;
      const yaw = rng() * Math.PI * 2;
      const leanX = (rng() - 0.5) * 0.06;
      const leanZ = (rng() - 0.5) * 0.06;

      this.dummyObj.position.set(wx, h - 0.14, wz);
      this.dummyObj.rotation.set(leanX, yaw, leanZ);
      this.dummyObj.scale.set(scale, scale * (0.92 + rng() * 0.22), scale);
      this.dummyObj.updateMatrix();

      if (biome === 'frostpeak') {
        if (counts.snow_pine >= MAX_SNOW_PINE_PER_CHUNK) continue;
        this.writeBucketInstance('snow_pine', slot, counts.snow_pine++, this.dummyObj.matrix);
        colliders.push({ x: wx, z: wz, radius: 0.48 * scale });
      } else {
        // Emerald Coast: rich blend of broadleaf oaks and evergreen pines
        const pickOak = rng() < 0.55;
        if (pickOak && counts.oak < MAX_OAK_PER_CHUNK) {
          this.writeBucketInstance('oak', slot, counts.oak++, this.dummyObj.matrix);
          colliders.push({ x: wx, z: wz, radius: 0.52 * scale });
        } else if (counts.tree < MAX_PINE_PER_CHUNK) {
          this.writeBucketInstance('tree', slot, counts.tree++, this.dummyObj.matrix);
          colliders.push({ x: wx, z: wz, radius: 0.48 * scale });
        }
      }
    }

    // 2. Biome-Aware Rocks (Emerald: Mossy Boulders; Sunstone: Tall Desert Spires; Frostpeak: Glacial Boulders)
    for (let attempt = 0; attempt < 18; attempt++) {
      const wx = originX + rng() * CHUNK_SIZE;
      const wz = originZ + rng() * CHUNK_SIZE;
      if (isClearZone(wx, wz, 6.5)) continue;

      const h = getTerrainHeight(wx, wz);
      if (h < WATER_LEVEL - 0.2) continue;
      const biome = getBiomeAt(wx, wz);
      if (biome === 'emerald' && getTrailFactor(wx, wz) > 0.35) continue;

      if (biome === 'sunstone') {
        if (counts.desert_rock >= MAX_DESERT_ROCK_PER_CHUNK) continue;
        const sx = 0.85 + rng() * 0.95;
        const sy = 1.05 + rng() * 1.45; // Tall sculpted canyon spires
        const sz = 0.85 + rng() * 0.95;
        this.dummyObj.position.set(wx, h - 0.26, wz);
        this.dummyObj.rotation.set((rng() - 0.5) * 0.14, rng() * Math.PI * 2, (rng() - 0.5) * 0.14);
        this.dummyObj.scale.set(sx, sy, sz);
        this.dummyObj.updateMatrix();
        this.writeBucketInstance('desert_rock', slot, counts.desert_rock++, this.dummyObj.matrix);
        colliders.push({ x: wx, z: wz, radius: Math.max(sx, sz) * 0.85, topY: h + sy * 2.35, climbable: true });
      } else if (biome === 'frostpeak') {
        if (counts.ice_rock >= MAX_ICE_ROCK_PER_CHUNK) continue;
        const sx = 0.8 + rng() * 1.1;
        const sy = 0.72 + rng() * 0.95;
        const sz = 0.8 + rng() * 1.1;
        this.dummyObj.position.set(wx, h - 0.24, wz);
        this.dummyObj.rotation.set(rng() * 0.14, rng() * Math.PI * 2, rng() * 0.14);
        this.dummyObj.scale.set(sx, sy, sz);
        this.dummyObj.updateMatrix();
        this.writeBucketInstance('ice_rock', slot, counts.ice_rock++, this.dummyObj.matrix);
        colliders.push({ x: wx, z: wz, radius: Math.max(sx, sz) * 0.85, topY: h + sy * 1.45, climbable: true });
      } else {
        if (counts.boulder >= MAX_BOULDER_PER_CHUNK) continue;
        const sx = 0.72 + rng() * 1.15;
        const sy = 0.65 + rng() * 0.95;
        const sz = 0.72 + rng() * 1.15;
        this.dummyObj.position.set(wx, h - 0.22, wz);
        this.dummyObj.rotation.set(rng() * 0.18, rng() * Math.PI * 2, rng() * 0.18);
        this.dummyObj.scale.set(sx, sy, sz);
        this.dummyObj.updateMatrix();
        this.writeBucketInstance('boulder', slot, counts.boulder++, this.dummyObj.matrix);
        if (h > WATER_LEVEL + 0.4) {
          colliders.push({ x: wx, z: wz, radius: Math.max(sx, sz) * 0.85, topY: h + sy * 1.25, climbable: true });
        }
      }
    }

    // 3. Biome Ground Foliage (Emerald Coast: Bushes; Sunstone Canyon: Cacti with solid colliders)
    for (let attempt = 0; attempt < 16; attempt++) {
      const wx = originX + rng() * CHUNK_SIZE;
      const wz = originZ + rng() * CHUNK_SIZE;
      if (isClearZone(wx, wz, 5.2)) continue;

      const biome = getBiomeAt(wx, wz);
      if (biome === 'frostpeak') continue;

      const h = getTerrainHeight(wx, wz);
      if (h < WATER_LEVEL + 1.4 || h > 21) continue;
      if (getTerrainSlope(wx, wz) > 0.34) continue;
      if (biome === 'emerald' && getTrailFactor(wx, wz) > 0.25) continue;

      if (biome === 'sunstone') {
        if (counts.cactus >= MAX_CACTUS_PER_CHUNK) continue;
        const scale = 0.8 + rng() * 0.65;
        this.dummyObj.position.set(wx, h - 0.12, wz);
        this.dummyObj.rotation.set(0, rng() * Math.PI * 2, 0);
        this.dummyObj.scale.set(scale, scale * (0.9 + rng() * 0.32), scale);
        this.dummyObj.updateMatrix();
        this.writeBucketInstance('cactus', slot, counts.cactus++, this.dummyObj.matrix);
        colliders.push({ x: wx, z: wz, radius: 0.42 * scale });
      } else {
        if (counts.bush >= MAX_BUSH_PER_CHUNK) continue;
        const scale = 0.78 + rng() * 0.65;
        this.dummyObj.position.set(wx, h - 0.1, wz);
        this.dummyObj.rotation.set(0, rng() * Math.PI * 2, 0);
        this.dummyObj.scale.set(scale, scale * (0.85 + rng() * 0.28), scale);
        this.dummyObj.updateMatrix();
        this.writeBucketInstance('bush', slot, counts.bush++, this.dummyObj.matrix);
      }
    }

    // 4. Sculpted Ancient Stone Ruin Pillars & Arches + solid colliders
    if (rng() < 0.65) {
      for (let attempt = 0; attempt < 5 && counts.ruin < MAX_RUIN_PER_CHUNK; attempt++) {
        const wx = originX + rng() * CHUNK_SIZE;
        const wz = originZ + rng() * CHUNK_SIZE;
        if (isClearZone(wx, wz, 11)) continue;

        const h = getTerrainHeight(wx, wz);
        if (h < WATER_LEVEL + 2.2) continue;
        if (getTerrainSlope(wx, wz) > 0.24) continue;
        if (getTrailFactor(wx, wz) > 0.3) continue;

        const scale = 0.85 + rng() * 0.5;
        const syRuin = scale * (0.8 + rng() * 0.45);
        this.dummyObj.position.set(wx, h - 0.16, wz);
        this.dummyObj.rotation.set((rng() - 0.5) * 0.14, rng() * Math.PI * 2, (rng() - 0.5) * 0.14);
        this.dummyObj.scale.set(scale, syRuin, scale);
        this.dummyObj.updateMatrix();

        this.writeBucketInstance('ruin', slot, counts.ruin++, this.dummyObj.matrix);
        colliders.push({ x: wx, z: wz, radius: 0.76 * scale, topY: h + syRuin * 3.1, climbable: true });
      }
    }

    if (rng() < 0.38) {
      for (let attempt = 0; attempt < 4 && counts.ruin_arch < MAX_ARCH_PER_CHUNK; attempt++) {
        const wx = originX + rng() * CHUNK_SIZE;
        const wz = originZ + rng() * CHUNK_SIZE;
        if (isClearZone(wx, wz, 13)) continue;

        const h = getTerrainHeight(wx, wz);
        if (h < WATER_LEVEL + 2.5) continue;
        if (getTerrainSlope(wx, wz) > 0.18) continue;
        if (getTrailFactor(wx, wz) > 0.3) continue;

        const scale = 0.92 + rng() * 0.32;
        const yaw = rng() * Math.PI * 2;
        this.dummyObj.position.set(wx, h - 0.2, wz);
        this.dummyObj.rotation.set(0, yaw, 0);
        this.dummyObj.scale.set(scale, scale, scale);
        this.dummyObj.updateMatrix();
        this.writeBucketInstance('ruin_arch', slot, counts.ruin_arch++, this.dummyObj.matrix);
        // Side pillar colliders so player can walk cleanly THROUGH the stone arch opening
        const offset = 1.85 * scale;
        const cosY = Math.cos(yaw);
        const sinY = Math.sin(yaw);
        colliders.push({ x: wx + cosY * offset, z: wz - sinY * offset, radius: 0.65 * scale, topY: h + scale * 3.8, climbable: true });
        colliders.push({ x: wx - cosY * offset, z: wz + sinY * offset, radius: 0.65 * scale, topY: h + scale * 3.8, climbable: true });
      }
    }

    // Clear unused slots in all sculpted buckets & update active totals
    for (let k = 0; k < POOL_KINDS.length; k++) {
      const kind = POOL_KINDS[k];
      this.clearRemainingBucket(kind, slot, counts[kind]);
      this.buckets[kind].activeTotal += counts[kind];
    }

    // 5. Lush Wind-Swept Grass Clusters (Emerald Coast & lower meadows, scaled by preset)
    const grassBase = slot * MAX_GRASS_PER_CHUNK;
    let grassCount = 0;
    for (let attempt = 0; attempt < MAX_GRASS_PER_CHUNK * 1.65 && grassCount < MAX_GRASS_PER_CHUNK; attempt++) {
      const wx = originX + rng() * CHUNK_SIZE;
      const wz = originZ + rng() * CHUNK_SIZE;
      if (getBiomeAt(wx, wz) !== 'emerald') continue;

      const h = getTerrainHeight(wx, wz);
      if (h < WATER_LEVEL + 1.45 || h > 19.8) continue;
      if (getTerrainSlope(wx, wz) > 0.34) continue;
      if (getTrailFactor(wx, wz) > 0.48) continue;

      const s = 0.85 + rng() * 0.78;
      this.dummyObj.position.set(wx, h - 0.05, wz);
      this.dummyObj.rotation.set(0, rng() * Math.PI * 2, 0);
      this.dummyObj.scale.set(s, s * (0.88 + rng() * 0.45), s);
      this.dummyObj.updateMatrix();

      const idx = grassBase + grassCount;
      this.grassMatrices[idx].copy(this.dummyObj.matrix);
      this.grassColors[idx].copy(this.grassPalette[Math.floor(rng() * this.grassPalette.length)]);
      grassCount++;
    }
    for (let i = grassCount; i < MAX_GRASS_PER_CHUNK; i++) {
      this.grassMatrices[grassBase + i].copy(this.zeroMatrix);
    }

    // 6. Colorful Wildflower Patches (Emerald Coast)
    const flowerBase = slot * MAX_FLOWERS_PER_CHUNK;
    let flowerCount = 0;
    for (let attempt = 0; attempt < MAX_FLOWERS_PER_CHUNK * 2 && flowerCount < MAX_FLOWERS_PER_CHUNK; attempt++) {
      const wx = originX + rng() * CHUNK_SIZE;
      const wz = originZ + rng() * CHUNK_SIZE;
      if (getBiomeAt(wx, wz) !== 'emerald') continue;
      if (isClearZone(wx, wz, 3.2)) continue;

      const h = getTerrainHeight(wx, wz);
      if (h < WATER_LEVEL + 1.8 || h > 18.5) continue;
      if (getTerrainSlope(wx, wz) > 0.28) continue;
      if (getTrailFactor(wx, wz) > 0.42) continue;

      const s = 0.85 + rng() * 0.7;
      this.dummyObj.position.set(wx, h - 0.03, wz);
      this.dummyObj.rotation.set(0, rng() * Math.PI * 2, 0);
      this.dummyObj.scale.set(s, s * (0.9 + rng() * 0.35), s);
      this.dummyObj.updateMatrix();

      const idx = flowerBase + flowerCount;
      this.flowerMatrices[idx].copy(this.dummyObj.matrix);
      this.flowerColors[idx].copy(this.flowerPalette[Math.floor(rng() * this.flowerPalette.length)]);
      flowerCount++;
    }
    for (let i = flowerCount; i < MAX_FLOWERS_PER_CHUNK; i++) {
      this.flowerMatrices[flowerBase + i].copy(this.zeroMatrix);
    }

    return { counts, grassCount, flowerCount };
  }

  private unloadChunk(chunk: ActiveChunk): void {
    chunk.colliders.length = 0;

    const slot = chunk.slot;
    const vBase = slot * this.terrainVertsPerChunk;
    for (let i = 0; i < this.terrainVertsPerChunk; i++) {
      const dst3 = (vBase + i) * 3;
      this.terrainPosArr[dst3] = 0;
      this.terrainPosArr[dst3 + 1] = -999;
      this.terrainPosArr[dst3 + 2] = 0;
    }
    this.terrainPosAttr.needsUpdate = true;

    for (let k = 0; k < POOL_KINDS.length; k++) {
      const kind = POOL_KINDS[k];
      this.clearRemainingBucket(kind, slot, 0);
      const b = this.buckets[kind];
      b.activeTotal = Math.max(0, b.activeTotal - chunk.counts[kind]);
    }

    const grassBase = slot * MAX_GRASS_PER_CHUNK;
    for (let i = 0; i < MAX_GRASS_PER_CHUNK; i++) {
      this.grassMatrices[grassBase + i].copy(this.zeroMatrix);
    }
    const flowerBase = slot * MAX_FLOWERS_PER_CHUNK;
    for (let i = 0; i < MAX_FLOWERS_PER_CHUNK; i++) {
      this.flowerMatrices[flowerBase + i].copy(this.zeroMatrix);
    }

    this.freeSlots.push(slot);
    this.cullDirty = true;
  }

  public setGraphicsQuality(quality: GraphicsQuality): void {
    const isPerformance = quality === 'performance';
    const nextTreeShadows = quality === 'high' || quality === 'cinematic';
    if (nextTreeShadows !== this.treeCastShadows) {
      this.treeCastShadows = nextTreeShadows;
      const treeKinds: readonly SculptedPoolKind[] = ['tree', 'oak', 'snow_pine'];
      for (let k = 0; k < treeKinds.length; k++) {
        const meshes = this.buckets[treeKinds[k]].meshes;
        for (let m = 0; m < meshes.length; m++) {
          meshes[m].castShadow = nextTreeShadows && m === 0 && treeKinds[k] === 'tree';
        }
      }
    }

    this.grassUniforms.uFogDensity.value =
      isPerformance ? FOG_DENSITY_PERFORMANCE : FOG_DENSITY;

    const nextGrassCap = quality === 'performance' ? 90 : quality === 'balanced' ? 90 : MAX_GRASS_PER_CHUNK;
    const nextGrassDist = quality === 'performance' ? 36 : quality === 'balanced' ? 36 : 82;
    const nextFlowerCap = quality === 'performance' ? 0 : quality === 'balanced' ? 0 : MAX_FLOWERS_PER_CHUNK;
    if (
      nextGrassCap !== this.grassDensityCap ||
      nextGrassDist !== this.grassDrawDist ||
      nextFlowerCap !== this.flowerDensityCap
    ) {
      this.grassDensityCap = nextGrassCap;
      this.grassDrawDist = nextGrassDist;
      this.flowerDensityCap = nextFlowerCap;
      this.cullDirty = true;
    }

    if (isPerformance !== this.useLightweightMaterials) {
      this.useLightweightMaterials = isPerformance;
      this.terrainMergedMesh.material = isPerformance
        ? this.terrainMaterialLambert
        : this.terrainMaterialStandard;
      for (const [pool, pair] of this.poolMaterialPairs) {
        pool.material = isPerformance ? pair.lambert : pair.standard;
      }
      this.cullDirty = true;
    }

    const nextRadius = isPerformance ? 1 : CHUNK_GRID_RADIUS;
    if (nextRadius !== this.activeGridRadius) {
      this.activeGridRadius = nextRadius;
      if (!Number.isNaN(this.lastCenterCx) && !Number.isNaN(this.lastCenterCz)) {
        this.updateDesiredGrid(this.lastCenterCx, this.lastCenterCz);
      }
    }
    this.cullDirty = true;
  }

  public syncFogColor(color: THREE.Color): void {
    this.grassUniforms.uFogColor.value.copy(color);
  }

  public forceCullRefresh(focusPos: THREE.Vector3, camera: THREE.PerspectiveCamera): void {
    this.cullDirty = true;
    this.refreshVisibleInstances(focusPos, camera);
  }

  public syncGrassEnvironment(
    fogColor: THREE.Color,
    fogDensity: number,
    sunDir: THREE.Vector3,
    sunColor: THREE.Color,
    nightFactor: number,
    windStrength: number
  ): void {
    this.grassUniforms.uFogColor.value.copy(fogColor);
    this.grassUniforms.uFogDensity.value = fogDensity;
    this.grassUniforms.uSunDir.value.copy(sunDir);
    this.grassUniforms.uSunColor.value.copy(sunColor);
    this.grassUniforms.uNightFactor.value = nightFactor;
    this.grassUniforms.uWindStrength.value = windStrength;
  }

  public getActiveChunkCount(): number {
    return this.activeChunks.size;
  }

  public dispose(): void {
    this.activeChunks.clear();
    this.scene.remove(this.terrainMergedMesh);
    this.terrainCombinedGeom.dispose();
    for (const geom of this.geometryPool) geom.dispose();
    this.geometryPool.length = 0;
    this.terrainMaterialStandard.dispose();
    this.terrainMaterialLambert.dispose();

    const allPools: THREE.InstancedMesh[] = [this.grass, this.wildflowers, this.cobblestones];
    for (let k = 0; k < POOL_KINDS.length; k++) {
      allPools.push(...this.buckets[POOL_KINDS[k]].meshes);
    }

    for (const pool of allPools) {
      this.scene.remove(pool);
      pool.geometry.dispose();
      const pair = this.poolMaterialPairs.get(pool);
      if (pair) {
        pair.standard.dispose();
        if (pair.lambert !== pair.standard) pair.lambert.dispose();
        this.poolMaterialPairs.delete(pool);
      } else if (Array.isArray(pool.material)) {
        pool.material.forEach((m) => m.dispose());
      } else {
        pool.material.dispose();
      }
    }
  }
}
