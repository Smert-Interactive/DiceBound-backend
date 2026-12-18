import { Module } from '@nestjs/common';
import { PrismaModule } from '../../database/prisma.module.js';
import { CharacterDataValidator } from './character-data.validator.js';
import { CharactersController } from './characters.controller.js';
import { CharactersService } from './characters.service.js';
import { CharacterHistoryController } from './character-history.controller.js';
import { CharacterHistoryService } from './character-history.service.js';
import { CharacterSharesController } from './character-shares.controller.js';
import { CharacterSharesService } from './character-shares.service.js';

@Module({
  imports: [PrismaModule],
  controllers: [
    CharactersController,
    CharacterHistoryController,
    CharacterSharesController,
  ],
  providers: [
    CharactersService,
    CharacterDataValidator,
    CharacterHistoryService,
    CharacterSharesService,
  ],
})
export class CharactersModule {}
