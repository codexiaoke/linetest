import { createHash } from 'node:crypto';
import { readFileSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import type { AssetRecord, SfxPreset } from '@linetest/contracts';
import { desktopPackageRoot } from '../../../infra/app-paths.js';

// 仅收录 FSD50K 逐条标记 CC0 的录音。键为成品 WAV 的 SHA-256，便于修改卡转正后恢复来源。
const recordings = new Map<string, readonly [string, number]>([
  ['7a46eb1a31c146951b231c7036eb0ba1a8079459668fbc63b38d4bd311e988cc', ['steps_forest', 422739]],
  ['ead4e7faa0fbe30d76daf8c33f865ee7a9c5eb155fe4e2a9e3e3f3bc54d2d457', ['steps_wood', 119913]],
  ['11384c5f9d74bbc8f4e79610a1cd7f4b06e377a92f12209fc78a4bb7cf9791a3', ['run_away', 316923]],
  ['9b66c604321988eb55f9e82e34bdd60f37f750c2b21132c821f9026aa8b373d7', ['hang_up', 361153]],
  ['b97dd458574cb09d81ac94c959344094c243e1eb012c8023bb0abffe51cb2246', ['gravel', 422758]],
  ['c926336b35575c363a4e28a3747d82cde98dec370cab4f7b7b7f7b3f49987f58', ['steel_steps', 422687]],
  ['0a23fd12e58160c3c764f025c03bed9b06aaeed21ac1ed080e4c3d0f3051f818', ['knock', 237937]],
  ['62abacffe8db98b9f70e524726a7456b072577c08024920f812b4f4ff37b7fbe', ['door_close', 219480]],
  ['9363b522262b3edf998cd6a20229cd764bdb3ad3e9a6f095fa60d7da67e6d8f9', ['elevator', 146342]],
  ['b9fdbf7c14456678791752d671ff63d437e0bf08d07987f824ada658dd9a4a5a', ['knock_fast', 144510]],
  ['280d9ff366e528759fee7714f202e291a13984dfafde3853f693599f89b5680e', ['drawer_open', 245782]],
  ['8581eb346426c579fa42dc767bc0ef3f0b72c4699c9ab0a19b3ac8cff076a381', ['drawer_close', 237380]],
  ['11dac7cb3c8615fa8ffc1708d2f045ffd962a614081bd47672ada8f5539eaa45', ['hinge', 216878]],
  ['1504c813f7b2102e747437bbad885d6e83fe096a7865454b051709c804c45d72', ['zipper', 378401]],
  ['7f9a74747e17e6414c2fa9073b7b5ca8024c8676946a25bf0cea976ff52d134f', ['keys', 51441]],
  ['5c592ba31971e17f975fbdc659ba20dcb11de8095548268a93f4b2b0bea5d694', ['keys_drop', 51439]],
  ['7ca7039e606307254d8ae61b297037a9e9f61a490b8eca9da692de51c8765390', ['ticking', 253658]],
  ['f5aa8f795551e030cf191606ee78df6d0aee891b01a65b4471eca6065b016e60', ['coffee_spoon', 214850]],
  ['1b64fea9742c69ff13546950b3b832479d4e27715b29303d81812076d87d7139', ['cups', 214187]],
  ['7aecea6a6241dcb67bf8b825f894b1b41f6cb18cbd91501e5f1ee83fcca070fd', ['ice_glass', 406251]],
  ['8fff514d092ca9f822f1393e1ea48a86fdd2d13fe82adeaa77c80df138826eff', ['tea', 406717]],
  ['3c7b316244f9921f9e1661d63107ecda44db76bcb0dcdab202872a31d80834be', ['dishes', 322406]],
  ['55cb4a2e949d688401c2dda44c96dbe7de2be166669525c7fc9e93d931245cb3', ['pour_water', 319963]],
  ['cd0feab038ef3e299eb28abfe257f2d56478f73c90f54e97ce58b63bc217f18f', ['blade', 319532]],
  ['b6486fd2c63e56d8dd77a315e25be9e1bc8d1c05c7d8cdd499513efb9f95707d', ['crumple', 114299]],
  ['7be8cc3c6aa5dcfcddd1b394ea1db94c316d1d4f8e14fbc085445cb85eb6ab9e', ['rip_paper', 234221]],
  ['88ba03a61b40938b61cd8078e74fdc859941611f450183c44017679d53c93d78', ['scissors', 397610]],
  ['192f4357209cee4a73c4b05b646c686ffc367c80c2c5a6c44057df619969ae24', ['apple', 275015]],
  ['e18d64a83d46b3786399df85feec643f32b9c152384b88a966c9f477f98871ba', ['coin_spin', 91482]],
  ['4e4fda760b388efdcb469b668c3b0fabc9be8ab02bd610a14a7870ed472c4288', ['glass_break', 244238]],
  ['7e5e655d931b557a45880df6cf1b9a5ce683e416d4a3e631e6066be251a8da33', ['coin_toss', 360599]],
  ['48f4a4a64e6ca84b9dcc9891ddc873decd0f910e2592e4a8d7005a3897d0112a', ['splash', 190080]],
  ['406a3ce868a8c1a03c43829604dc79ca6d3c07be82288d821690db243895e8f8', ['egg_shell', 336621]],
  ['9c249da5135b717ddd19b6f90caa0d558d232f5007712861f13bf6fc852c9e00', ['sharpen', 336592]],
  ['dcdeec150e1b7c7d993c479e9bf107d6adad10d5c6f1f4829d6d934da27d8a22', ['oven_bell', 190582]],
  ['4d5bb00ba0a396eaff416a04a1cb5af7931ae8b72936fef7a2c8d943a002532d', ['coin_box', 19778]],
  ['a980cabcd4ede7d3f7ff4236b0887239be3f717fdf4163994ddd11a2e395dadb', ['ocean_break', 222638]],
  ['9c2c42cd745723b3376a5678dce14237fa75bdabd0633c08731217b672877ce7', ['cove', 77466]],
  ['49d5626931e176ef893753a1bad5c76a1448b42e6388f25d06e43d0200b80bb4', ['rain_road', 134956]],
  ['f20da1eb90ce77434940db63ec409c99804af02fcbaa04e28a2119192389972a', ['sleet', 413854]],
  ['d9a165185f17fd614ee09b40d9772237130692f61fcadad55f36de4920666b8a', ['car_rain', 369492]],
  ['6f50ac869c20870878e878bab4f2c5433619f809fa46a38dacd197a3997ddfcd', ['rain_thunder', 159684]],
  ['9875700f27126dccad92d941b62fe6cf58369d0c30a902c94d8cf9a290d6a2c5', ['stream', 403049]],
  ['9a5e243e3d8fd09387c9c952be43454b368047834aa31f3093c9b3ec676de40a', ['rapids', 205177]],
  ['f760c6da3dfbb35aeedd779954955882af4409d6fe599574c55711ac8d9d12d6', ['waterfall', 406065]],
  ['b29c007d7972a0dd9573b2c7a5e3938a060cb046e17b4de0623acb4a5754d33d', ['cave', 130368]],
  ['0806c6b3e3c49576b61a9a8436d2e9db7425537b512c695bf3eef3a2314c209d', ['night_frogs', 370864]],
  ['22db82f3b268a8a366e864491de53cd0934d31d349351729a0203b1509aa4cdd', ['seabird', 55060]],
  ['da1fd35bdf181055fb5ac83fc560f7e80378fff3e3718129eabeededab039f8e', ['brook_birds', 202150]],
  ['77df1047b579e08fbed85ac8cb72d52f5736fd82541e06db4f84a5df1912266e', ['reeds', 411846]],
  ['9bc4231ba4bc22e371170b07ed58a2a3df5ea8eff9023db8d54c304f09cad887', ['draft', 361414]],
  ['5825d125e4d918463806a6d9705ccc4c90001f19f8c7ce6c33577acc8d4bc782', ['leaves', 405140]],
  ['8f3d7d8694be3a2b18bd35dc1488491d59dc765c32ad1c1c3a580d9ce7f22e1c', ['cricket', 141471]],
  ['88fbe03deeb5ebb388e96943e4e080b7dea5032ae51dd22cde51867672d1bca6', ['pond', 251495]],
  ['35b2ef3033e832f302be118599867519467cc90f437a0fc72cf90c4e32717129', ['cicada', 243044]],
  ['7832f4711a31d7995ed7eb1b2554f5a0e84eca1d4f317ab90c8fbdf3c3600989', ['fireplace', 164471]],
  ['b24ae17de2700635ef76f4b6271cfa5f024c4ef4c6e36d9a649f106857abba64', ['embers', 264312]],
  ['e10193dbf8492d4f945d768c2a097434db6c876af8b45ec75255146e40cd8723', ['freeway', 160684]],
  ['ba2e04aadf540c59e5b6fb4027a8df6ef4faea5e3c32357ad0c5bb5a4660014d', ['passing', 280204]],
  ['ded260083041a8e25f0774a0d0d4ec145f1d5ca5c85468e9bf32c336f26a1012', ['train', 141272]],
  ['870bd6a40fc869165b25351f155608e25ae4f401be07d0b6418ffe8ffcc09f25', ['train_far', 434714]],
  ['c5fe8ae0d0f7c384919524adc3c279cf9c5227abf07d92b93cf376ea10b8ff2c', ['city_night', 134953]],
  ['9ca1bf5bca8626476758b16b6f9fa01bdf391b8ae3afaab38d645d2add808a16', ['dripping', 392668]],
  ['e708311990f2f2caa790b4bae80177ec965a6f2183d5daffb41cd1f60fefe965', ['car_park', 332641]],
  ['4c6eff3f37587f9a8242ba9f0279673f48170d841be5895195218be6e0e7a525', ['field_wind', 180328]],
  ['3f1d9c2e8b085d9ff353efd743cabba73422b6aee5b5ba80fdbf4b9181158c7f', ['wet_cricket', 323426]],
]);
/** 修改卡不信任客户端声明的授权，直接用已经核验的文件指纹识别实录。 */
export function presetLicense(digest: string): Pick<AssetRecord, 'licenseStatus' | 'sourceUrl'> {
  const number = recordings.get(digest)?.[1];
  return number
    ? { licenseStatus: 'licensed', sourceUrl: 'https://freesound.org/s/' + number + '/' }
    : { licenseStatus: 'owned' };
}

/** 只允许目录中预置的 ID，缺文件、软链、时长变化或内容不符都拒绝使用。 */
export function readRecording(meta: SfxPreset) {
  const packaged = process.resourcesPath && join(process.resourcesPath, 'sfx');
  const folder =
    packaged && !process.defaultApp ? packaged : join(desktopPackageRoot(), 'resources', 'sfx');
  const file = join(folder, meta.id + '.wav');
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size !== 44 + (meta.durationTicks * 8) / 5)
    throw new Error('内置音效文件无效：' + meta.label);
  const wav = readFileSync(file);
  const sha256 = createHash('sha256').update(wav).digest('hex');
  if (recordings.get(sha256)?.[0] !== meta.id) throw new Error('内置音效文件已变化：' + meta.label);
  return { meta, wav, durationTicks: meta.durationTicks, sha256 };
}
