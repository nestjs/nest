import { Logger } from '@nestjs/common';
import { isPackageMissing } from '@nestjs/common/internal';

const MISSING_REQUIRED_DEPENDENCY = (
  defaultPlatform: string,
  transport: string,
) =>
  `No driver (${transport}) has been selected. In order to use the default driver, please, install the "${defaultPlatform}" package ($ npm install ${defaultPlatform}).`;

const FAILED_REQUIRED_DEPENDENCY = (
  defaultPlatform: string,
  transport: string,
) =>
  `The "${defaultPlatform}" package, the default driver (${transport}), failed to load.`;

const logger = new Logger('PackageLoader');

export async function loadAdapter(
  defaultPlatform: string,
  transport: string,
  loaderFn?: Function,
) {
  try {
    return loaderFn ? await loaderFn() : await import(defaultPlatform);
  } catch (e) {
    if (isPackageMissing(defaultPlatform, e)) {
      logger.error(MISSING_REQUIRED_DEPENDENCY(defaultPlatform, transport));
    } else {
      logger.error(
        FAILED_REQUIRED_DEPENDENCY(defaultPlatform, transport),
        e?.stack ?? e,
      );
    }
    Logger.flush();
    process.exit(1);
  }
}
