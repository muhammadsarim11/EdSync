import dotenv from 'dotenv';
dotenv.config();

import validateEnv from '../config/validateEnv.js';
import { startEmailWorker } from './emailWorker.js';

validateEnv();
startEmailWorker();
