function sameValues(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!Object.is(a[i], b[i])) return false;
  }
  return true;
}

// WLD character clips typically repeat the same timestamps and uniform
// scales across dozens of bones. Keep one candidate per track length for
// this clip only. Equal length alone does not imply equal timing.
export function writeAnimationChannels(doc, animation, tracks, isCharacter) {
  const byLength = isCharacter ? new Map() : null;
  const accessor = (name, values, type) => doc.createAccessor(name)
    .setArray(new Float32Array(values)).setType(type);
  const sampler = (time, name, values, type) => {
    const result = doc.createAnimationSampler()
      .setInput(time).setOutput(accessor(name, values, type));
    animation.addSampler(result);
    return result;
  };

  for (const [node, { input, scale, rotation, translation }] of tracks) {
    const previous = byLength?.get(input.length);
    const sameTime = previous && sameValues(previous.input, input);
    const time = sameTime ? previous.time : accessor('time', input, 'SCALAR');
    const scaleSampler = sameTime && sameValues(previous.scale, scale)
      ? previous.scaleSampler
      : sampler(time, 'scale', scale, 'VEC3');
    byLength?.set(input.length, { input, time, scale, scaleSampler });

    // Channels still target individual nodes, even for a shared sampler.
    const channel = (path, source) => animation.addChannel(doc.createAnimationChannel()
      .setTargetNode(node).setTargetPath(path).setSampler(source));
    channel('scale', scaleSampler);
    channel('rotation', sampler(time, 'rotation', rotation, 'VEC4'));
    channel('translation', sampler(time, 'translation', translation, 'VEC3'));
  }
}
