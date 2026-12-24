import * as THREE from 'three';

/**
 * Refined stylized explorer character inspired by Breath of the Wild and Sable:
 * Sleeker silhouette, clearly separated legs & cuffed leather boots, flared cobalt tunic,
 * leather adventurer pack, brass belt buckle, expressive head/hair, flowing two-segment
 * terracotta scarf/cape, and deployable cloth-and-wood wind glider.
 */
export class CharacterMesh {
  public readonly root = new THREE.Group();
  public readonly bodyPivot = new THREE.Group();
  public readonly headPivot = new THREE.Group();
  public readonly leftArmPivot = new THREE.Group();
  public readonly rightArmPivot = new THREE.Group();
  public readonly leftLegPivot = new THREE.Group();
  public readonly rightLegPivot = new THREE.Group();
  public readonly scarfPivot = new THREE.Group();
  public readonly scarfTipPivot = new THREE.Group();
  public readonly gliderGroup = new THREE.Group();
  public readonly contactShadow: THREE.Mesh;

  constructor(contactShadowTexture: THREE.Texture) {
    const tunicMat = new THREE.MeshStandardMaterial({
      color: 0x2f7ca1,
      roughness: 0.72,
      metalness: 0.04,
      flatShading: true,
    });
    const tunicTrimMat = new THREE.MeshStandardMaterial({
      color: 0x1f5670,
      roughness: 0.78,
      flatShading: true,
    });
    const scarfMat = new THREE.MeshStandardMaterial({
      color: 0xd95a38,
      roughness: 0.8,
      side: THREE.DoubleSide,
      flatShading: true,
    });
    const skinMat = new THREE.MeshStandardMaterial({
      color: 0xf2caa4,
      roughness: 0.72,
    });
    const hairMat = new THREE.MeshStandardMaterial({
      color: 0x543b2a,
      roughness: 0.86,
      flatShading: true,
    });
    const pantsMat = new THREE.MeshStandardMaterial({
      color: 0xe6dac4,
      roughness: 0.86,
    });
    const leatherMat = new THREE.MeshStandardMaterial({
      color: 0x69452e,
      roughness: 0.88,
      flatShading: true,
    });
    const brassMat = new THREE.MeshStandardMaterial({
      color: 0xe8be62,
      roughness: 0.38,
      metalness: 0.65,
    });
    const gliderClothMat = new THREE.MeshStandardMaterial({
      color: 0xf7ecd4,
      roughness: 0.7,
      side: THREE.DoubleSide,
      flatShading: true,
    });

    this.root.add(this.bodyPivot);

    // Sleeker upper torso + flared lower tunic skirt
    const chest = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.19, 0.44, 8), tunicMat);
    chest.position.y = 1.24;
    chest.castShadow = true;
    this.bodyPivot.add(chest);

    const tunicSkirt = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.31, 0.36, 8), tunicMat);
    tunicSkirt.position.y = 0.88;
    tunicSkirt.castShadow = true;
    this.bodyPivot.add(tunicSkirt);

    const skirtHem = new THREE.Mesh(new THREE.CylinderGeometry(0.305, 0.32, 0.06, 8), tunicTrimMat);
    skirtHem.position.y = 0.72;
    this.bodyPivot.add(skirtHem);

    // Leather belt + brass buckle
    const belt = new THREE.Mesh(new THREE.CylinderGeometry(0.215, 0.225, 0.09, 8), leatherMat);
    belt.position.y = 1.03;
    this.bodyPivot.add(belt);

    const buckle = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.09, 0.06), brassMat);
    buckle.position.set(0, 1.03, 0.21);
    this.bodyPivot.add(buckle);

    // Sleek adventurer backpack with bedroll & brass clasp
    const pack = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.38, 0.18), leatherMat);
    pack.position.set(0, 1.23, -0.22);
    pack.castShadow = true;
    this.bodyPivot.add(pack);

    const packFlap = new THREE.Mesh(new THREE.BoxGeometry(0.33, 0.12, 0.2), tunicTrimMat);
    packFlap.position.set(0, 1.38, -0.22);
    this.bodyPivot.add(packFlap);

    const bedroll = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.065, 0.38, 7), scarfMat);
    bedroll.rotation.z = Math.PI / 2;
    bedroll.position.set(0, 1.48, -0.21);
    this.bodyPivot.add(bedroll);

    const packStrap = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.06, 0.06), brassMat);
    packStrap.position.set(0, 1.24, -0.32);
    this.bodyPivot.add(packStrap);

    // Draped terracotta shoulder mantle + 2-segment flowing scarf/cape
    const mantle = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.3, 0.15, 8), scarfMat);
    mantle.position.y = 1.45;
    mantle.castShadow = true;
    this.bodyPivot.add(mantle);

    this.scarfPivot.position.set(0, 1.43, -0.17);
    const scarfUpper = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.38, 0.04), scarfMat);
    scarfUpper.position.set(0, -0.19, -0.04);
    scarfUpper.castShadow = true;
    this.scarfPivot.add(scarfUpper);

    this.scarfTipPivot.position.set(0, -0.36, -0.04);
    const scarfLower = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.38, 0.035), scarfMat);
    scarfLower.position.set(0, -0.19, 0);
    scarfLower.castShadow = true;
    this.scarfTipPivot.add(scarfLower);
    this.scarfPivot.add(this.scarfTipPivot);
    this.bodyPivot.add(this.scarfPivot);

    // Better-proportioned head + layered stylized hair
    this.headPivot.position.set(0, 1.54, 0);
    const head = new THREE.Mesh(new THREE.IcosahedronGeometry(0.195, 1), skinMat);
    head.scale.set(0.96, 1.05, 0.96);
    head.position.y = 0.18;
    head.castShadow = true;
    this.headPivot.add(head);

    const hairCrown = new THREE.Mesh(new THREE.IcosahedronGeometry(0.22, 0), hairMat);
    hairCrown.scale.set(1.02, 0.85, 1.08);
    hairCrown.position.set(0, 0.25, -0.03);
    this.headPivot.add(hairCrown);

    const hairBack = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.26, 6), hairMat);
    hairBack.rotation.x = -0.55;
    hairBack.position.set(0, 0.16, -0.16);
    this.headPivot.add(hairBack);

    this.bodyPivot.add(this.headPivot);

    // Slimmer articulated Arms with sleeves & wrist cuffs
    const upperArmGeom = new THREE.CylinderGeometry(0.068, 0.056, 0.48, 6);
    const cuffGeom = new THREE.CylinderGeometry(0.065, 0.062, 0.09, 6);
    const handGeom = new THREE.SphereGeometry(0.056, 6, 5);

    this.leftArmPivot.position.set(-0.27, 1.37, 0);
    const lArm = new THREE.Mesh(upperArmGeom, tunicMat);
    lArm.position.y = -0.22;
    lArm.castShadow = true;
    const lCuff = new THREE.Mesh(cuffGeom, leatherMat);
    lCuff.position.y = -0.45;
    const lHand = new THREE.Mesh(handGeom, skinMat);
    lHand.position.y = -0.52;
    this.leftArmPivot.add(lArm, lCuff, lHand);
    this.bodyPivot.add(this.leftArmPivot);

    this.rightArmPivot.position.set(0.27, 1.37, 0);
    const rArm = new THREE.Mesh(upperArmGeom, tunicMat);
    rArm.position.y = -0.22;
    rArm.castShadow = true;
    const rCuff = new THREE.Mesh(cuffGeom, leatherMat);
    rCuff.position.y = -0.45;
    const rHand = new THREE.Mesh(handGeom, skinMat);
    rHand.position.y = -0.52;
    this.rightArmPivot.add(rArm, rCuff, rHand);
    this.bodyPivot.add(this.rightArmPivot);

    // Clearly separated Legs with cuffed explorer boots
    const legGeom = new THREE.CylinderGeometry(0.082, 0.068, 0.44, 6);
    const bootShaftGeom = new THREE.CylinderGeometry(0.078, 0.074, 0.24, 6);
    const bootFootGeom = new THREE.BoxGeometry(0.14, 0.12, 0.24);
    const bootCuffGeom = new THREE.CylinderGeometry(0.088, 0.084, 0.06, 6);

    this.leftLegPivot.position.set(-0.14, 0.74, 0);
    const lLeg = new THREE.Mesh(legGeom, pantsMat);
    lLeg.position.y = -0.2;
    lLeg.castShadow = true;
    const lBootShaft = new THREE.Mesh(bootShaftGeom, leatherMat);
    lBootShaft.position.y = -0.52;
    lBootShaft.castShadow = true;
    const lBootCuff = new THREE.Mesh(bootCuffGeom, tunicTrimMat);
    lBootCuff.position.y = -0.4;
    const lBootFoot = new THREE.Mesh(bootFootGeom, leatherMat);
    lBootFoot.position.set(0, -0.66, 0.045);
    lBootFoot.castShadow = true;
    this.leftLegPivot.add(lLeg, lBootShaft, lBootCuff, lBootFoot);
    this.bodyPivot.add(this.leftLegPivot);

    this.rightLegPivot.position.set(0.14, 0.74, 0);
    const rLeg = new THREE.Mesh(legGeom, pantsMat);
    rLeg.position.y = -0.2;
    rLeg.castShadow = true;
    const rBootShaft = new THREE.Mesh(bootShaftGeom, leatherMat);
    rBootShaft.position.y = -0.52;
    rBootShaft.castShadow = true;
    const rBootCuff = new THREE.Mesh(bootCuffGeom, tunicTrimMat);
    rBootCuff.position.y = -0.4;
    const rBootFoot = new THREE.Mesh(bootFootGeom, leatherMat);
    rBootFoot.position.set(0, -0.66, 0.045);
    rBootFoot.castShadow = true;
    this.rightLegPivot.add(rLeg, rBootShaft, rBootCuff, rBootFoot);
    this.bodyPivot.add(this.rightLegPivot);

    // Deployable Stylized Paraglider
    this.gliderGroup.position.set(0, 2.02, 0.02);
    const crossbar = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 2.4, 6), leatherMat);
    crossbar.rotation.z = Math.PI / 2;
    this.gliderGroup.add(crossbar);

    const wingShape = new THREE.Shape();
    wingShape.moveTo(-1.4, -0.25);
    wingShape.lineTo(0, 0.62);
    wingShape.lineTo(1.4, -0.25);
    wingShape.lineTo(0.98, -0.7);
    wingShape.lineTo(0, -0.32);
    wingShape.lineTo(-0.98, -0.7);
    wingShape.closePath();

    const wingGeom = new THREE.ShapeGeometry(wingShape);
    wingGeom.rotateX(Math.PI / 2);
    const wingMesh = new THREE.Mesh(wingGeom, gliderClothMat);
    wingMesh.position.y = 0.08;
    wingMesh.castShadow = true;
    this.gliderGroup.add(wingMesh);

    const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.03, 0.88), scarfMat);
    stripe.position.set(0, 0.1, 0.07);
    this.gliderGroup.add(stripe);

    this.gliderGroup.visible = false;
    this.gliderGroup.scale.set(0.01, 0.01, 0.01);
    this.bodyPivot.add(this.gliderGroup);

    // Soft dark contact shadow blob placed on the terrain directly beneath the explorer
    const shadowGeom = new THREE.PlaneGeometry(1.55, 1.55);
    shadowGeom.rotateX(-Math.PI / 2);
    const shadowMat = new THREE.MeshBasicMaterial({
      map: contactShadowTexture,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    });
    this.contactShadow = new THREE.Mesh(shadowGeom, shadowMat);
    this.contactShadow.renderOrder = 1;
  }
}
