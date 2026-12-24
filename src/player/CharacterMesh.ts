import * as THREE from 'three';

/**
 * Articulated stylized explorer character inspired by Breath of the Wild and Sable:
 * Cobalt-teal traveler tunic, warm terracotta flowing scarf, leather pack,
 * articulated limbs, and a deployable cloth-and-wood wind glider.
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
  public readonly gliderGroup = new THREE.Group();

  constructor() {
    const tunicMat = new THREE.MeshStandardMaterial({
      color: 0x2d7496, // BotW Champion cobalt-teal
      roughness: 0.78,
      flatShading: true,
    });
    const scarfMat = new THREE.MeshStandardMaterial({
      color: 0xd45736, // Sable warm terracotta cloak/scarf
      roughness: 0.82,
      side: THREE.DoubleSide,
      flatShading: true,
    });
    const skinMat = new THREE.MeshStandardMaterial({
      color: 0xf0c7a0,
      roughness: 0.75,
    });
    const hairMat = new THREE.MeshStandardMaterial({
      color: 0x4c3627,
      roughness: 0.88,
      flatShading: true,
    });
    const pantsMat = new THREE.MeshStandardMaterial({
      color: 0xe6dac2,
      roughness: 0.85,
    });
    const leatherMat = new THREE.MeshStandardMaterial({
      color: 0x62412c,
      roughness: 0.9,
      flatShading: true,
    });
    const gliderClothMat = new THREE.MeshStandardMaterial({
      color: 0xf4e8ce,
      roughness: 0.72,
      side: THREE.DoubleSide,
      flatShading: true,
    });

    this.root.add(this.bodyPivot);

    // Torso (tapered stylized tunic)
    const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.3, 0.72, 7), tunicMat);
    torso.position.y = 1.06;
    torso.castShadow = true;
    this.bodyPivot.add(torso);

    // Belt
    const belt = new THREE.Mesh(new THREE.CylinderGeometry(0.285, 0.295, 0.11, 7), leatherMat);
    belt.position.y = 0.82;
    this.bodyPivot.add(belt);

    // Explorer backpack
    const pack = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.42, 0.22), leatherMat);
    pack.position.set(0, 1.12, -0.24);
    pack.castShadow = true;
    this.bodyPivot.add(pack);

    // Bedroll strapped on top of backpack
    const bedroll = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.42, 6), scarfMat);
    bedroll.rotation.z = Math.PI / 2;
    bedroll.position.set(0, 1.38, -0.24);
    this.bodyPivot.add(bedroll);

    // Flowing terracotta shoulder wrap + trailing scarf
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.31, 0.14, 7), scarfMat);
    collar.position.y = 1.42;
    this.bodyPivot.add(collar);

    this.scarfPivot.position.set(0, 1.4, -0.18);
    const scarfTail = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.68, 0.05), scarfMat);
    scarfTail.position.set(0, -0.34, -0.05);
    scarfTail.castShadow = true;
    this.scarfPivot.add(scarfTail);
    this.bodyPivot.add(this.scarfPivot);

    // Head + stylized hair/hood silhouette
    this.headPivot.position.set(0, 1.5, 0);
    const head = new THREE.Mesh(new THREE.IcosahedronGeometry(0.22, 1), skinMat);
    head.position.y = 0.18;
    head.castShadow = true;
    this.headPivot.add(head);

    const hairCap = new THREE.Mesh(new THREE.IcosahedronGeometry(0.245, 0), hairMat);
    hairCap.scale.set(1.02, 0.86, 1.06);
    hairCap.position.set(0, 0.25, -0.03);
    this.headPivot.add(hairCap);
    this.bodyPivot.add(this.headPivot);

    // Articulated Arms
    const armGeom = new THREE.CylinderGeometry(0.075, 0.065, 0.56, 6);
    const handGeom = new THREE.SphereGeometry(0.065, 6, 5);

    this.leftArmPivot.position.set(-0.31, 1.34, 0);
    const leftArm = new THREE.Mesh(armGeom, tunicMat);
    leftArm.position.y = -0.26;
    leftArm.castShadow = true;
    const leftHand = new THREE.Mesh(handGeom, skinMat);
    leftHand.position.y = -0.55;
    this.leftArmPivot.add(leftArm, leftHand);
    this.bodyPivot.add(this.leftArmPivot);

    this.rightArmPivot.position.set(0.31, 1.34, 0);
    const rightArm = new THREE.Mesh(armGeom, tunicMat);
    rightArm.position.y = -0.26;
    rightArm.castShadow = true;
    const rightHand = new THREE.Mesh(handGeom, skinMat);
    rightHand.position.y = -0.55;
    this.rightArmPivot.add(rightArm, rightHand);
    this.bodyPivot.add(this.rightArmPivot);

    // Articulated Legs + Leather Boots
    const legGeom = new THREE.CylinderGeometry(0.095, 0.08, 0.48, 6);
    const bootGeom = new THREE.BoxGeometry(0.16, 0.24, 0.24);

    this.leftLegPivot.position.set(-0.13, 0.72, 0);
    const leftLeg = new THREE.Mesh(legGeom, pantsMat);
    leftLeg.position.y = -0.24;
    leftLeg.castShadow = true;
    const leftBoot = new THREE.Mesh(bootGeom, leatherMat);
    leftBoot.position.set(0, -0.58, 0.03);
    leftBoot.castShadow = true;
    this.leftLegPivot.add(leftLeg, leftBoot);
    this.bodyPivot.add(this.leftLegPivot);

    this.rightLegPivot.position.set(0.13, 0.72, 0);
    const rightLeg = new THREE.Mesh(legGeom, pantsMat);
    rightLeg.position.y = -0.24;
    rightLeg.castShadow = true;
    const rightBoot = new THREE.Mesh(bootGeom, leatherMat);
    rightBoot.position.set(0, -0.58, 0.03);
    rightBoot.castShadow = true;
    this.rightLegPivot.add(rightLeg, rightBoot);
    this.bodyPivot.add(this.rightLegPivot);

    // Deployable Stylized Paraglider (hidden until gliding)
    this.gliderGroup.position.set(0, 2.02, 0.02);
    const crossbar = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 2.3, 6), leatherMat);
    crossbar.rotation.z = Math.PI / 2;
    this.gliderGroup.add(crossbar);

    const wingShape = new THREE.Shape();
    wingShape.moveTo(-1.35, -0.25);
    wingShape.lineTo(0, 0.58);
    wingShape.lineTo(1.35, -0.25);
    wingShape.lineTo(0.95, -0.68);
    wingShape.lineTo(0, -0.32);
    wingShape.lineTo(-0.95, -0.68);
    wingShape.closePath();

    const wingGeom = new THREE.ShapeGeometry(wingShape);
    wingGeom.rotateX(Math.PI / 2);
    const wingMesh = new THREE.Mesh(wingGeom, gliderClothMat);
    wingMesh.position.y = 0.08;
    wingMesh.castShadow = true;
    this.gliderGroup.add(wingMesh);

    // Decorative terracotta stripe across glider center
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.03, 0.85), scarfMat);
    stripe.position.set(0, 0.1, 0.06);
    this.gliderGroup.add(stripe);

    this.gliderGroup.visible = false;
    this.gliderGroup.scale.set(0.01, 0.01, 0.01);
    this.bodyPivot.add(this.gliderGroup);
  }
}
