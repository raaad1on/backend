import { GetNodesBalancersCommand } from '@contract/commands';
import { createZodDto } from 'nestjs-zod';

export class GetNodesBalancersResponseDto extends createZodDto(
    GetNodesBalancersCommand.ResponseSchema,
) {}
