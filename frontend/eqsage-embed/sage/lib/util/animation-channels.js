function sameValues(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!Object.is(a[i], b[i])) return false;
  }
  return true;
}

// Character rigs repeat whole bone tracks, especially for bones held at rest.
// Accessors belong to the document. Samplers and channels belong to one
// animation, so only the writer's output accessors survive between clips.
export function writeAnimationChannels(doc, animation, tracks, outputs) {
  const times = new Map();
  const samplers = new Map();
  const accessor = (name, values, type) => doc.createAccessor(name)
    .setArray(values).setType(type);
  const output = (path, values, type) => {
    const samples = new Float32Array(values);
    if (!outputs) return accessor(path, samples, type);
    // The first vector narrows the search. Always check all stored values,
    // including the sign of zero, before reusing an existing accessor.
    const key = `${path}/${samples.length}/${samples[0]}/${samples[1]}/${samples[2]}`;
    const candidate = outputs.get(key);
    if (candidate && sameValues(candidate.getArray(), samples)) return candidate;
    const result = accessor(path, samples, type);
    outputs.set(key, result);
    return result;
  };

  for (const [node, track] of tracks) {
    const input = track.input;
    const previous = times.get(input.length);
    const time = previous && sameValues(previous.input, input)
      ? previous.time : accessor('time', new Float32Array(input), 'SCALAR');
    if (outputs) times.set(input.length, { input, time });

    const channel = (path, type) => {
      const samples = output(path, track[path], type);
      let sampler = samplers.get(samples);
      if (!sampler || sampler.getInput() !== time) {
        sampler = doc.createAnimationSampler().setInput(time).setOutput(samples);
        animation.addSampler(sampler);
        if (outputs) samplers.set(samples, sampler);
      }
      animation.addChannel(doc.createAnimationChannel()
        .setTargetNode(node).setTargetPath(path).setSampler(sampler));
    };
    channel('scale', 'VEC3');
    channel('rotation', 'VEC4');
    channel('translation', 'VEC3');
  }
}
