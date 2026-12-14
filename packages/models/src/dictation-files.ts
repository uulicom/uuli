// Pinned ONNX conversions. File names, byte counts and SHA-256 digests are part of the app.
import type { ModelFiles } from './model-files.ts';
export const dictationFiles: Record<string, ModelFiles> = {
  'parakeet-v2': {
    repo: 'istupakov/parakeet-tdt-0.6b-v2-onnx',
    rev: '109a6cdeeff6c99d6d0e487ae24cffdef58c3d84',
    files: [
      ['nemo128.onnx', 139764, 'a9fde1486ebfcc08f328d75ad4610c67835fea58c73ba57e3209a6f6cf019e9f'],
      [
        'encoder-model.int8.onnx',
        652184014,
        '3e0581fda6ab843888b51e56d7ee78b6d5bc3237ec113af1f732d1d5286aa155'
      ],
      [
        'decoder_joint-model.int8.onnx',
        8998286,
        'a449f49acd68979d418651dd2dcb737cc0f1bf0225e009e29ee326354edbf7d3'
      ],
      ['vocab.txt', 9384, 'ec182b70dd42113aff6c5372c75cac58c952443eb22322f57bbd7f53977d497d']
    ]
  },
  'parakeet-v3': {
    repo: 'istupakov/parakeet-tdt-0.6b-v3-onnx',
    rev: '36f28a2de19134f6ff12d6fe9da639041b92ae7f',
    files: [
      ['nemo128.onnx', 139764, 'a9fde1486ebfcc08f328d75ad4610c67835fea58c73ba57e3209a6f6cf019e9f'],
      [
        'encoder-model.int8.onnx',
        652183999,
        '6139d2fa7e1b086097b277c7149725edbab89cc7c7ae64b23c741be4055aff09'
      ],
      [
        'decoder_joint-model.int8.onnx',
        18202004,
        'eea7483ee3d1a30375daedc8ed83e3960c91b098812127a0d99d1c8977667a70'
      ],
      ['vocab.txt', 93939, 'd58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d']
    ]
  },
  'whisper-tiny': {
    repo: 'onnx-community/whisper-tiny',
    rev: 'ff4177021cc41f7db950912b73ea4fdf7d01d8e7',
    files: [
      ['config.json', 2243, '46aeea0a406afbeb563fc8e59ca10609203df4299af6a83f73752fef369efd2d'],
      [
        'tokenizer.json',
        2480466,
        '27fc476bfe7f17299480be2273fc0608e4d5a99aba2ab5dec5374b4482d1a566'
      ],
      [
        'tokenizer_config.json',
        282683,
        '2a4c4281cf9f51ac6ccc406fdc711a087afe6530f671fa7b80953edc498275ce'
      ],
      [
        'preprocessor_config.json',
        339,
        'a6a76d28c93edb273669eb9e0b0636a2bddbb1272c3261e47b7ca6dfdbac1b8d'
      ],
      [
        'generation_config.json',
        3772,
        'f5c67e5a4f7102f8cb4d058bc95da276bbc19eeec997267c3bb0f25ef68facd1'
      ],
      [
        'onnx/encoder_model_quantized.onnx',
        10124990,
        '2af4a414ca47aa30f61246017e5fe82b0a8d229281d1255ba666a2a7f6b84d19'
      ],
      [
        'onnx/decoder_model_merged_quantized.onnx',
        30719241,
        '25e807a962b6349356d0ea5d0dfe530b7e5bf0e2a484aeca0359d03143faddd3'
      ]
    ]
  },
  'whisper-base': {
    repo: 'onnx-community/whisper-base',
    rev: '27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c',
    files: [
      ['config.json', 2243, 'f4d0608f7d918166da7edb3e188de5ef1bfe70d9802e785d271fd88111e9cf4b'],
      [
        'tokenizer.json',
        2480466,
        '27fc476bfe7f17299480be2273fc0608e4d5a99aba2ab5dec5374b4482d1a566'
      ],
      [
        'tokenizer_config.json',
        282682,
        '2e036e4dbacfdeb7242c7d4ec4149f4a16e86026048f94d1637e3a8ee9c6a573'
      ],
      [
        'preprocessor_config.json',
        339,
        'a6a76d28c93edb273669eb9e0b0636a2bddbb1272c3261e47b7ca6dfdbac1b8d'
      ],
      [
        'generation_config.json',
        3832,
        '61070cf8de25b1e9256e8e102ded49d8d24a8369ed36ef84fdf21549e68125a0'
      ],
      [
        'onnx/encoder_model_quantized.onnx',
        23201314,
        '5862993336bf33acd23736071aae2b32261d3b1b2f37780194460d4ef974dd46'
      ],
      [
        'onnx/decoder_model_merged_quantized.onnx',
        53693315,
        'fa3ef9902734ce5ae6f9ef2bdb2ba9a6c4b5785b09f4f420ce036573dc9d090b'
      ]
    ]
  },
  'whisper-small': {
    repo: 'onnx-community/whisper-small',
    rev: '36050c46d777d46dc4b5f43f6d90574fc38f8732',
    files: [
      ['config.json', 2227, '457854d452f17661e197d74aee12b8e74fb75ba30ebfaa7426d0d61ea1e08a18'],
      [
        'tokenizer.json',
        2480466,
        '27fc476bfe7f17299480be2273fc0608e4d5a99aba2ab5dec5374b4482d1a566'
      ],
      [
        'tokenizer_config.json',
        282683,
        '2a4c4281cf9f51ac6ccc406fdc711a087afe6530f671fa7b80953edc498275ce'
      ],
      [
        'preprocessor_config.json',
        339,
        'a6a76d28c93edb273669eb9e0b0636a2bddbb1272c3261e47b7ca6dfdbac1b8d'
      ],
      [
        'generation_config.json',
        3893,
        'f538b28220c6a6d6f1af1458d4141cacb4ef4963df3de98a19490440c412ddf0'
      ],
      [
        'onnx/encoder_model_quantized.onnx',
        92326160,
        'a43a83f3c5361cd591cfa7c36f14b43cf7cb22f47a415cc14a8d557be800fa92'
      ],
      [
        'onnx/decoder_model_merged_quantized.onnx',
        156750845,
        'ec07c3cbb64172c39791e26ee870a65ac22b458c36722bfe2776b3dbf741e0c9'
      ]
    ]
  },
  'whisper-medium': {
    repo: 'Xenova/whisper-medium',
    rev: '8c5b90880ab9f79487ab33613413431bf661d595',
    files: [
      ['config.json', 2256, 'a9c2ef0290a8fa3d203231dd01a074891b7f595d5d305ead2aac8ac5e6e47105'],
      [
        'tokenizer.json',
        2480466,
        '27fc476bfe7f17299480be2273fc0608e4d5a99aba2ab5dec5374b4482d1a566'
      ],
      [
        'tokenizer_config.json',
        282683,
        '2a4c4281cf9f51ac6ccc406fdc711a087afe6530f671fa7b80953edc498275ce'
      ],
      [
        'preprocessor_config.json',
        339,
        'a6a76d28c93edb273669eb9e0b0636a2bddbb1272c3261e47b7ca6dfdbac1b8d'
      ],
      [
        'generation_config.json',
        3694,
        'c57f39da43ff86f60451a1c978743ca48fd995ac5d7e3c3534f856d0bed57770'
      ],
      [
        'onnx/encoder_model_quantized.onnx',
        313468028,
        '7d6b4a00e441271646327f8a71b6e1bd1a305013cd914b51ddd76919c59ee3af'
      ],
      [
        'onnx/decoder_model_merged_quantized.onnx',
        462661606,
        '2cdd6d06ebdf9d993d21117bfeeb7e9b399521b7766d3df77c54a85d6dcf3c08'
      ]
    ]
  },
  'whisper-large-v3-turbo': {
    repo: 'onnx-community/whisper-large-v3-turbo',
    rev: '360ebcde2559d60bb474678be3c1de9ef347d01a',
    files: [
      ['config.json', 1332, '35cd83669f75bc2867f3b3a4461850392d5e308cd6ea951c3700539883c28df1'],
      [
        'tokenizer.json',
        2480617,
        '6d8cbd7cd0d8d5815e478dac67b85a26bbe77c1f5e0c6d76d1ce2abc0e5f21ca'
      ],
      [
        'tokenizer_config.json',
        282843,
        '844b642c73a91359722f47b35705f7174686df33d252695d8572cf9ac03a6389'
      ],
      [
        'preprocessor_config.json',
        340,
        '7ccc62c6f2765af1f3b46c00c9b5894426835a05021c8b9c01eecb6dfb542711'
      ],
      [
        'generation_config.json',
        3897,
        '16f95291d2f47c944d3c2b19390bba7965666555c1ea2a0bdc850d1fab45612f'
      ],
      [
        'onnx/encoder_model_quantized.onnx',
        644822195,
        'd2f853dc3254fdc0079f55dd4433ea716ac98ec5574d3b475f288f2a77cebba9'
      ],
      [
        'onnx/decoder_model_merged_quantized.onnx',
        439936716,
        '61481bd3be3a445d5a4b9070e8f8b2c6cc4fbbbbdc9f0e7ed048a132b8b84e0d'
      ]
    ]
  },
  'whisper-large-v3': {
    repo: 'Xenova/whisper-large-v3',
    rev: '67bf02d92b7754a1ff82a7f8545f8b8c378b2ef0',
    files: [
      ['config.json', 1449, '9789834324881505abe59bc8cab8d689ab42f0183fbe3b6019c94709dde0173f'],
      [
        'tokenizer.json',
        2480617,
        '6d8cbd7cd0d8d5815e478dac67b85a26bbe77c1f5e0c6d76d1ce2abc0e5f21ca'
      ],
      [
        'tokenizer_config.json',
        282843,
        '844b642c73a91359722f47b35705f7174686df33d252695d8572cf9ac03a6389'
      ],
      [
        'preprocessor_config.json',
        340,
        '7ccc62c6f2765af1f3b46c00c9b5894426835a05021c8b9c01eecb6dfb542711'
      ],
      [
        'generation_config.json',
        3841,
        'd0af5dde8bd7f0a9f4fb369ac3d8a8f2c8791ccc3419d94dcef36e5278a574d1'
      ],
      [
        'onnx/encoder_model_quantized.onnx',
        645260435,
        '0b8641e5caa47d0227ec4acd9aaccb281e1e02d3ec0f2f704a373e08cecdde8e'
      ],
      [
        'onnx/decoder_model_merged_quantized.onnx',
        915059840,
        '3a80cd1c62771d59595f8b64d168cbd151cf6cba1d29aa340e39b4ed74059f30'
      ]
    ]
  },
  cohere: {
    repo: 'onnx-community/cohere-transcribe-03-2026-ONNX',
    rev: '31b1c6211c9000d76b077ddd23b74c9090badeba',
    files: [
      ['config.json', 5102, '09cec8fb9a44e8c278b23efd2b8afbf29e560c2eb2b5c1a6b448d8b33a6632bf'],
      [
        'generation_config.json',
        233,
        'dd575639e03b2651c2ecad52c1a51e6126d2a516780cfe85e7b4517f05bd9754'
      ],
      [
        'onnx/decoder_model_merged_q4.onnx',
        193099,
        'a565cdfa7ad3e12e1149e8cdcf519ade36f9e76c43038471c876c25893f8f8bf'
      ],
      [
        'onnx/decoder_model_merged_q4.onnx_data',
        108855296,
        '9223643714186378c6aa0c95439d74298ed25d40b43b6737c55c016055ceb1ee'
      ],
      [
        'onnx/encoder_model_q4.onnx',
        1400792,
        'de0f7e2c5f4c2e46e3704704a3cb41153ed45f5af07530b4b1d34f895c36db4b'
      ],
      [
        'onnx/encoder_model_q4.onnx_data',
        2016067072,
        'c5c668cc8c5951c789893ad25b06c654fc7cced7fb0989ad7ef0fb44a0554ee6'
      ],
      [
        'preprocessor_config.json',
        565,
        '25dee36a3a47950bbed2e8c7332e99a87f1b3244864db23f972ccd4121eb469d'
      ],
      [
        'processor_config.json',
        634,
        'b362db9538c695d84be46232025d8488423bd47a0fa3412d6019ec32c0615940'
      ],
      [
        'tokenizer.json',
        1152395,
        'e263c0ba13be0f0803705b002756908f84efc6e75a4c273231a01c4371908a2b'
      ],
      [
        'tokenizer_config.json',
        4549,
        '4c8fec06c9e195180299db3baa370d0090be68ec611cadcf54c43217a306ca05'
      ]
    ]
  },
  'cohere-2': {
    repo: 'rjwittams/cohere-transcribe-2-onnx-q4',
    rev: 'b9c7d3f8e0432961622014271c96cad6b58dce82',
    files: [
      ['decoder.onnx', 70715, '3f0fe6f8d6bb77b90704e8f4226f4c8d9eb20e05613269373aef9e947e3ad75a'],
      [
        'decoder.onnx.data',
        88444928,
        'def4718fa513bd8a90edca92ffbe2d051b16f9c153908347ae194f5db78b8661'
      ],
      ['encoder.onnx', 1880180, '236fc46345119c166ee66db253ae88001f5919b1f3bf49b745bc6d3e4ad4658f'],
      [
        'encoder.onnx.data',
        1282897920,
        'a9b43e1515e0fa5e842f759ce490e03fe60d8c32354b9fb704cb406e60ea2290'
      ],
      [
        'tokenizer.json',
        1816684,
        'e1d0e811976d86979b8d4320d26b52c626b45588b1d9bb39846613bdb054fee5',
        {
          repo: 'CohereLabs/cohere-transcribe-2.0',
          rev: '9a3e4a35285e4d7a390bd632bc6a90c871fc7531'
        }
      ],
      [
        'processor_config.json',
        1187,
        'c6b8badb39b4621af0348edf9c2fca088ff178d8b6e664933c5023ced493b773',
        {
          repo: 'CohereLabs/cohere-transcribe-2.0',
          rev: '9a3e4a35285e4d7a390bd632bc6a90c871fc7531'
        }
      ]
    ]
  },
  'cohere-2-nano': {
    repo: 'rjwittams/cohere-transcribe-2-nano-onnx-q4',
    rev: '9cc0018099d977756fb517f2f03c118a7661b661',
    files: [
      ['decoder.onnx', 36711, 'f08f34ae80458cd74e5a5eae16947b8eeb0f3a569c5df50ce80955e72d35748e'],
      [
        'decoder.onnx.data',
        54906880,
        '2de24f541f534126dbda64d8d4eb2aa6dac2bcd8f210143736a7383e36d5405e'
      ],
      ['encoder.onnx', 863923, '54c4b2730e5ab9d4aa07fe8fe5f2c12d6119be672cfe2fab8a3dab5e4caff162'],
      [
        'encoder.onnx.data',
        237529088,
        'e16816f27c11cfb0eb1f18ea5b74cf679a46cbea73710607368637e0b7ef63ff'
      ],
      [
        'tokenizer.json',
        1816684,
        'e1d0e811976d86979b8d4320d26b52c626b45588b1d9bb39846613bdb054fee5',
        {
          repo: 'CohereLabs/cohere-transcribe-2.0-nano',
          rev: '6ae4cfe3a74eb329fc34d991e52fc027d0210ff7'
        }
      ],
      [
        'processor_config.json',
        1187,
        'c6b8badb39b4621af0348edf9c2fca088ff178d8b6e664933c5023ced493b773',
        {
          repo: 'CohereLabs/cohere-transcribe-2.0-nano',
          rev: '6ae4cfe3a74eb329fc34d991e52fc027d0210ff7'
        }
      ]
    ]
  }
};
