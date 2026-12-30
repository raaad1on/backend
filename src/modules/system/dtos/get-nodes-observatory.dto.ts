import { GetNodesObservatoryCommand } from '@contract/commands';
import { createZodDto } from 'nestjs-zod';

export class GetNodesObservatoryResponseDto extends createZodDto(
    GetNodesObservatoryCommand.ResponseSchema,
) {}
