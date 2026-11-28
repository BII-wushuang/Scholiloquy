"""Build mobile Kokoro int8 weights, preserving STFT phase convolutions.

Matches sherpa-onnx scripts/kokoro/v1.0/dynamic_quantization.py, including
upstream fix #4087: quantizing the two STFT convolutions can create NaN audio.
Mac continues to use the original full-precision model.
"""
import os
import sys
import shutil
import tempfile
from pathlib import Path

import onnx
from onnxruntime.quantization import QuantType, quantize_dynamic

source, destination = map(Path, sys.argv[1:])
temporary = destination.with_suffix('.partial.onnx')
excluded = ['/decoder/generator/Conv', '/decoder/generator/Conv_1']
try:
    # ORT writes an inferred graph beside its input; never write into installed
    # user model storage. Use disposable build inputs instead.
    with tempfile.TemporaryDirectory(prefix='kokoro-quantize-', dir=destination.parent) as workspace:
        build_input = Path(workspace) / 'model.onnx'
        shutil.copyfile(source, build_input)
        quantize_dynamic(str(build_input), str(temporary), weight_type=QuantType.QUInt8,
                         nodes_to_exclude=excluded)
    model = onnx.load(str(temporary))
    # Newer quantizers reorder outer producers without accounting for lexical
    # captures in Loop subgraphs. Restore that dependency order before checking.
    def free_inputs(graph):
        used = set()
        defined = {item.name for item in graph.input} | {item.name for item in graph.initializer}
        for node in graph.node:
            used.update(name for name in node.input if name)
            defined.update(node.output)
            for attribute in node.attribute:
                if attribute.type == onnx.AttributeProto.GRAPH:
                    used.update(free_inputs(attribute.g))
        return used - defined

    def sort_graph(graph):
        producers = {name for node in graph.node for name in node.output}
        pending = list(graph.node)
        ordered, available = [], set()
        while pending:
            progress = False
            for node in pending[:]:
                dependencies = set(node.input)
                for attribute in node.attribute:
                    if attribute.type == onnx.AttributeProto.GRAPH:
                        dependencies.update(free_inputs(attribute.g))
                if (dependencies & producers) <= available:
                    ordered.append(node); available.update(node.output)
                    pending.remove(node); progress = True
            if not progress:
                raise ValueError('Quantized graph has cyclic dependencies')
        del graph.node[:]
        graph.node.extend(ordered)
        for node in graph.node:
            for attribute in node.attribute:
                if attribute.type == onnx.AttributeProto.GRAPH:
                    sort_graph(attribute.g)

    sort_graph(model.graph)
    onnx.checker.check_model(model)
    onnx.save(model, str(temporary))
    nodes = {node.name: node.op_type for node in model.graph.node}
    assert all(nodes.get(name) == 'Conv' for name in excluded), 'STFT must stay float'
    assert any(node.op_type in ('ConvInteger', 'MatMulInteger') for node in model.graph.node)
    assert temporary.stat().st_size < source.stat().st_size / 2
    os.replace(temporary, destination)
    print(f'Mobile model: {destination.stat().st_size:,} bytes; full precision: {source.stat().st_size:,}')
finally:
    temporary.unlink(missing_ok=True)
